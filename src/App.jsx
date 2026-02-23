import React, { useEffect, useMemo, useRef, useState } from "react";

/**
 * Food Goals (3 meals/day) - React + Vite single-file MVP
 * - LocalStorage persistence
 * - Next 6 meal slots (Breakfast/Lunch/Dinner at fixed anchor times)
 * - Templates (manual macros), planning, logging, dashboard, settings
 *
 * Notes:
 * - No snacking: only 3 meals/day.
 * - Auto-fill only fills unlocked slots.
 * - Logging does NOT create new slots; plan is always the next 6 upcoming meal times.
 */

// ------------------------
// Utilities
// ------------------------
const LS_KEY = "food_goals_v1";

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function sameDay(a, b) {
  const da = startOfDay(a).getTime();
  const db = startOfDay(b).getTime();
  return da === db;
}

function dateKey(d) {
  const x = startOfDay(d);
  return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}`;
}

function dateFromKeyLocal(k) {
  // k is "YYYY-MM-DD"
  const [y, m, d] = k.split("-").map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setHours(0, 0, 0, 0);
  return dt;
}

function formatDowDate(d) {
  const opts = { weekday: "short", month: "short", day: "numeric" };
  return d.toLocaleDateString(undefined, opts);
}

function formatTime(d) {
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function iso(d) {
  return new Date(d).toISOString();
}

function parseISO(s) {
  return new Date(s);
}

function uid(prefix = "id") {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}

// 3 meals/day anchor times
const MEAL_ANCHORS = [
  { type: "Breakfast", hour: 8, minute: 0 },
  { type: "Lunch", hour: 12, minute: 30 },
  { type: "Dinner", hour: 18, minute: 30 },
];

function buildMealTime(baseDate, anchor) {
  const d = new Date(baseDate);
  d.setHours(anchor.hour, anchor.minute, 0, 0);
  return d;
}

// Generate upcoming meal times after "now", enough to cover next 6
function nextMealTimes(now, count = 6) {
  const times = [];
  const today = startOfDay(now);

  // We'll search today + next 3 days; guaranteed enough for 6 slots (3 meals/day)
  for (let dayOffset = 0; dayOffset < 4; dayOffset++) {
    const day = new Date(today);
    day.setDate(day.getDate() + dayOffset);
    for (const anchor of MEAL_ANCHORS) {
      const t = buildMealTime(day, anchor);
      if (t.getTime() > now.getTime()) {
        times.push({ scheduledAt: t, mealType: anchor.type });
      }
    }
  }

  times.sort((a, b) => a.scheduledAt - b.scheduledAt);
  return times.slice(0, count);
}

// Rolling window dates inclusive of today
function rangeKeysBackFromToday(daysBackInclusive) {
  const keys = [];
  const today = startOfDay(new Date());
  for (let i = 0; i < daysBackInclusive; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() - i);
    keys.push(dateKey(d));
  }
  return keys;
}

// ------------------------
// Calorie target (MVP)
// Mifflin-St Jeor
// ------------------------
function activityFactor(level) {
  switch (level) {
    case "Sedentary":
      return 1.2;
    case "Light":
      return 1.375;
    case "Moderate":
      return 1.55;
    case "Active":
      return 1.725;
    default:
      return 1.2;
  }
}

function goalDeltaPerDay(goalRate) {
  // negative = deficit, positive = surplus
  // lb/week approximations:
  switch (goalRate) {
    case "Lose 1.0 lb/week":
      return -500;
    case "Lose 0.5 lb/week":
      return -250;
    case "Maintain":
      return 0;
    case "Gain 0.5 lb/week":
      return +250;
    case "Gain 1.0 lb/week":
      return +500;
    default:
      return 0;
  }
}

function estimateCalorieTarget(profile, latestWeightLbs) {
  // If manual target present, use it.
  if (profile.manualCalorieTarget && profile.manualCalorieTarget > 0) {
    return profile.manualCalorieTarget;
  }

  const heightIn = Number(profile.heightIn || 0);
  const age = Number(profile.age || 0);
  const sex = profile.sex; // "Male" | "Female" | "Unspecified"
  const weightLbs = Number(latestWeightLbs || profile.startWeightLbs || 0);

  if (!heightIn || !age || !weightLbs || !sex || sex === "Unspecified") {
    return null; // incomplete inputs
  }

  // Convert:
  const heightCm = heightIn * 2.54;
  const weightKg = weightLbs * 0.45359237;

  // Mifflin-St Jeor:
  // Men: BMR = 10W + 6.25H - 5A + 5
  // Women: BMR = 10W + 6.25H - 5A - 161
  let bmr = 10 * weightKg + 6.25 * heightCm - 5 * age;
  bmr += sex === "Male" ? 5 : -161;

  const tdee = bmr * activityFactor(profile.activityLevel || "Sedentary");
  const target = tdee + goalDeltaPerDay(profile.goalRate || "Maintain");

  // Light safety rails (very rough; keeps MVP from giving absurd targets)
  const min = sex === "Male" ? 1500 : 1200;
  const max = 4500;
  return Math.round(clamp(target, min, max));
}

// ------------------------
// Storage
// ------------------------
const DEFAULT_STATE = {
  version: 1,
  ui: {
    tab: "Plan", // Plan | Log | Dashboard | Settings
  },
  profile: {
    heightIn: 70, // default-ish, user should set
    age: 35,
    sex: "Unspecified", // "Male" | "Female" | "Unspecified"
    activityLevel: "Sedentary", // Sedentary | Light | Moderate | Active
    goalRate: "Maintain", // Lose 0.5 lb/week | Lose 1.0 lb/week | Maintain | Gain 0.5 lb/week | Gain 1.0 lb/week
    manualCalorieTarget: "",
    proteinTargetG: 170,
    fiberTargetG: 30,
    waterTargetL: 3.0,
    startWeightLbs: "",
  },
  templates: [
    // sample starter templates
    { id: uid("tmpl"), name: "Greek yogurt + berries", calories: 350, proteinG: 35, fiberG: 6, favorite: true },
    { id: uid("tmpl"), name: "Chicken + rice + veg", calories: 650, proteinG: 55, fiberG: 6, favorite: true },
    { id: uid("tmpl"), name: "Eggs + toast + fruit", calories: 500, proteinG: 28, fiberG: 6, favorite: false },
  ],
  // slots keyed by scheduledAt ISO string
  planSlots: {
    // [scheduledAtISO]: { scheduledAtISO, mealType, planned: {kind, templateId?, name?, macros?}, locked, status }
  },
  // logs: {id, timestampISO, slotScheduledAtISO?, name, calories, proteinG, fiberG, qty}
  foodLogs: [],
  // daily metrics keyed by dateKey
  daily: {
    // [YYYY-MM-DD]: { weightLbs?, waterL, alcoholDrinks }
  },
};

function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw);
    // basic merge in case of missing fields
    return {
      ...DEFAULT_STATE,
      ...parsed,
      ui: { ...DEFAULT_STATE.ui, ...(parsed.ui || {}) },
      profile: { ...DEFAULT_STATE.profile, ...(parsed.profile || {}) },
      templates: Array.isArray(parsed.templates) ? parsed.templates : DEFAULT_STATE.templates,
      planSlots: parsed.planSlots || {},
      foodLogs: Array.isArray(parsed.foodLogs) ? parsed.foodLogs : [],
      daily: parsed.daily || {},
    };
  } catch {
    return DEFAULT_STATE;
  }
}

function saveState(state) {
  localStorage.setItem(LS_KEY, JSON.stringify(state));
}

// ------------------------
// UI Components
// ------------------------
function TabButton({ active, onClick, children }) {
  return (
    <button
      onClick={onClick}
      style={{
        flex: 1,
        padding: "10px 8px",
        borderRadius: 12,
        border: "1px solid #ddd",
        background: active ? "#111" : "#fff",
        color: active ? "#fff" : "#111",
        fontWeight: 700,
      }}
    >
      {children}
    </button>
  );
}

function Card({ title, right, children }) {
  return (
    <div
      style={{
        border: "1px solid #e5e5e5",
        borderRadius: 16,
        padding: 14,
        background: "#fff",
        boxShadow: "0 1px 2px rgba(0,0,0,0.04)",
        marginBottom: 12,
      }}
    >
      {(title || right) && (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <div style={{ fontWeight: 800 }}>{title}</div>
          <div>{right}</div>
        </div>
      )}
      {children}
    </div>
  );
}

function MetricRow({ label, value, sub }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "6px 0" }}>
      <div>
        <div style={{ fontWeight: 700 }}>{label}</div>
        {sub ? <div style={{ color: "#666", fontSize: 12 }}>{sub}</div> : null}
      </div>
      <div style={{ fontWeight: 800 }}>{value}</div>
    </div>
  );
}

function Pill({ text, tone = "gray" }) {
  const bg = tone === "green" ? "#e8f6ee" : tone === "red" ? "#fdecec" : tone === "blue" ? "#eaf1ff" : "#f2f2f2";
  const fg = tone === "green" ? "#136f3a" : tone === "red" ? "#9b1c1c" : tone === "blue" ? "#1e40af" : "#333";
  return (
    <span
      style={{
        padding: "4px 8px",
        borderRadius: 999,
        background: bg,
        color: fg,
        fontWeight: 800,
        fontSize: 12,
        border: "1px solid rgba(0,0,0,0.06)",
      }}
    >
      {text}
    </span>
  );
}

function SmallButton({ onClick, children, tone = "default" }) {
  const bg =
    tone === "primary" ? "#111" : tone === "danger" ? "#a11" : tone === "ghost" ? "transparent" : "#f5f5f5";
  const fg = tone === "primary" ? "#fff" : tone === "danger" ? "#fff" : "#111";
  const border = tone === "ghost" ? "1px solid #ddd" : "1px solid rgba(0,0,0,0.08)";
  return (
    <button
      onClick={onClick}
      style={{
        padding: "8px 10px",
        borderRadius: 12,
        border,
        background: bg,
        color: fg,
        fontWeight: 800,
      }}
    >
      {children}
    </button>
  );
}

function Input({ label, value, onChange, type = "text", placeholder, rightHint }) {
  return (
    <label style={{ display: "block", marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div style={{ fontWeight: 800, marginBottom: 6 }}>{label}</div>
        {rightHint ? <div style={{ color: "#777", fontSize: 12 }}>{rightHint}</div> : null}
      </div>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        type={type}
        placeholder={placeholder}
        style={{
          width: "100%",
          padding: "10px 12px",
          borderRadius: 12,
          border: "1px solid #ddd",
          fontSize: 16,
        }}
      />
    </label>
  );
}

function Select({ label, value, onChange, options, rightHint }) {
  return (
    <label style={{ display: "block", marginBottom: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div style={{ fontWeight: 800, marginBottom: 6 }}>{label}</div>
        {rightHint ? <div style={{ color: "#777", fontSize: 12 }}>{rightHint}</div> : null}
      </div>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          width: "100%",
          padding: "10px 12px",
          borderRadius: 12,
          border: "1px solid #ddd",
          fontSize: 16,
          background: "#fff",
        }}
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
}

function Modal({ open, title, onClose, children }) {
  if (!open) return null;
  return (
    <div
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.35)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
        padding: 12,
        zIndex: 50,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth: 520,
          background: "#fff",
          borderRadius: 18,
          padding: 14,
          boxShadow: "0 8px 25px rgba(0,0,0,0.25)",
          maxHeight: "82vh",
          overflow: "auto",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <div style={{ fontWeight: 900, fontSize: 16 }}>{title}</div>
          <SmallButton tone="ghost" onClick={onClose}>
            Close
          </SmallButton>
        </div>
        {children}
      </div>
    </div>
  );
}

// ------------------------
// Main App
// ------------------------
export default function App() {
  const [state, setState] = useState(loadState);

  // Save on changes
  useEffect(() => {
    saveState(state);
  }, [state]);

  // Keep Plan Slots up to date (ensure next 6 exist)
  useEffect(() => {
    ensureNext6Slots();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Also refresh plan when tab switches back to Plan
  useEffect(() => {
    if (state.ui.tab === "Plan") {
      ensureNext6Slots();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.ui.tab]);

  function updateState(updater) {
    setState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      return next;
    });
  }

  function ensureNext6Slots() {
    updateState((prev) => {
      const now = new Date();
      const upcoming = nextMealTimes(now, 6);
      const planSlots = { ...(prev.planSlots || {}) };

      // Helper: choose template for slot
      const chooseTemplateId = (mealType, lastTemplateId) => {
        const templates = prev.templates || [];
        if (!templates.length) return null;

        // favorites first
        const favs = templates.filter((t) => t.favorite);
        const pool = favs.length ? favs : templates;

        // avoid immediate repeat if possible
        const nonRepeat = pool.filter((t) => t.id !== lastTemplateId);
        const finalPool = nonRepeat.length ? nonRepeat : pool;

        // simple deterministic-ish pick: rotate using current day+mealType hash
        const seed = `${dateKey(now)}|${mealType}|${templates.length}`;
        let h = 0;
        for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;

        const idx = h % finalPool.length;
        return finalPool[idx].id;
      };

      // find last planned template among upcoming to reduce repeats
      let lastTemplateId = null;
      const sortedExisting = Object.values(planSlots)
        .map((s) => ({ ...s, scheduledAt: parseISO(s.scheduledAtISO) }))
        .sort((a, b) => a.scheduledAt - b.scheduledAt);

      for (const s of sortedExisting) {
        if (s.planned?.kind === "template") lastTemplateId = s.planned.templateId;
      }

      for (const item of upcoming) {
        const scheduledAtISO = iso(item.scheduledAt);
        const existing = planSlots[scheduledAtISO];

        if (!existing) {
          // create new slot
          const templateId = chooseTemplateId(item.mealType, lastTemplateId);
          const planned =
            templateId != null
              ? { kind: "template", templateId }
              : { kind: "empty" };

          if (planned.kind === "template") lastTemplateId = planned.templateId;

          planSlots[scheduledAtISO] = {
            scheduledAtISO,
            mealType: item.mealType,
            planned,
            locked: false,
            status: "Planned", // Planned | Eaten | Skipped
            createdAtISO: iso(new Date()),
          };
        } else {
          // If it exists, do nothing.
          // (We specifically avoid overwriting locked slots.)
        }
      }

      // Optional cleanup: remove very old slots (more than 7 days ago) to keep storage tidy
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 7);
      for (const k of Object.keys(planSlots)) {
        const dt = parseISO(k);
        if (dt.getTime() < cutoff.getTime()) delete planSlots[k];
      }

      return { ...prev, planSlots };
    });
  }

  // ------------------------
  // Derived data
  // ------------------------
  const templatesById = useMemo(() => {
    const m = new Map();
    for (const t of state.templates || []) m.set(t.id, t);
    return m;
  }, [state.templates]);

  const upcomingSlots = useMemo(() => {
    const now = new Date();
    const upcomingTimes = nextMealTimes(now, 6);
    return upcomingTimes
      .map((x) => state.planSlots[iso(x.scheduledAt)])
      .filter(Boolean)
      .sort((a, b) => parseISO(a.scheduledAtISO) - parseISO(b.scheduledAtISO));
  }, [state.planSlots]);

  function slotPlannedDisplay(slot) {
    if (!slot?.planned) return { title: "—", macros: null };
    if (slot.planned.kind === "template") {
      const t = templatesById.get(slot.planned.templateId);
      if (!t) return { title: "Template missing", macros: null };
      return { title: t.name, macros: { calories: t.calories, proteinG: t.proteinG, fiberG: t.fiberG } };
    }
    if (slot.planned.kind === "custom") {
      return {
        title: slot.planned.name || "Custom",
        macros: slot.planned.macros || null, // may be null in MVP
      };
    }
    if (slot.planned.kind === "empty") {
      return { title: "Add templates in Settings → Meals", macros: null };
    }
    return { title: "—", macros: null };
  }

  const todayKey = dateKey(new Date());

  const todayDaily = state.daily[todayKey] || { weightLbs: "", waterL: 0, alcoholDrinks: 0 };
  const latestWeight = useMemo(() => {
    // prefer today’s weight, else find most recent
    if (todayDaily.weightLbs) return Number(todayDaily.weightLbs);
    // search back 30 days
    const keys = rangeKeysBackFromToday(30);
    for (const k of keys) {
      const d = state.daily[k];
      if (d?.weightLbs) return Number(d.weightLbs);
    }
    return Number(state.profile.startWeightLbs || 0) || null;
  }, [state.daily, state.profile.startWeightLbs, todayDaily.weightLbs]);

  const calorieTarget = useMemo(() => {
    return estimateCalorieTarget(
      {
        ...state.profile,
        manualCalorieTarget: state.profile.manualCalorieTarget ? Number(state.profile.manualCalorieTarget) : null,
      },
      latestWeight
    );
  }, [state.profile, latestWeight]);

  function logsInDateKey(k) {
  const start = dateFromKeyLocal(k); // local midnight
  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  const startMs = start.getTime();
  const endMs = end.getTime();

  return (state.foodLogs || []).filter((e) => {
    const t = parseISO(e.timestampISO).getTime();
    return t >= startMs && t < endMs;
  });
}

  function sumMacros(entries) {
    let calories = 0,
      proteinG = 0,
      fiberG = 0;
    for (const e of entries) {
      const qty = Number(e.qty || 1);
      calories += Number(e.calories || 0) * qty;
      proteinG += Number(e.proteinG || 0) * qty;
      fiberG += Number(e.fiberG || 0) * qty;
    }
    return { calories: Math.round(calories), proteinG: Math.round(proteinG), fiberG: Math.round(fiberG) };
  }

  const todayTotals = useMemo(() => sumMacros(logsInDateKey(todayKey)), [state.foodLogs, todayKey]);

  const last7Totals = useMemo(() => {
    const keys = rangeKeysBackFromToday(7);
    const all = keys.flatMap((k) => logsInDateKey(k));
    return sumMacros(all);
  }, [state.foodLogs]);

  const last30Totals = useMemo(() => {
    const keys = rangeKeysBackFromToday(30);
    const all = keys.flatMap((k) => logsInDateKey(k));
    return sumMacros(all);
  }, [state.foodLogs]);

  const last7Avg = useMemo(() => {
    return {
      calories: Math.round(last7Totals.calories / 7),
      proteinG: Math.round(last7Totals.proteinG / 7),
      fiberG: Math.round(last7Totals.fiberG / 7),
    };
  }, [last7Totals]);

  const last30Avg = useMemo(() => {
    return {
      calories: Math.round(last30Totals.calories / 30),
      proteinG: Math.round(last30Totals.proteinG / 30),
      fiberG: Math.round(last30Totals.fiberG / 30),
    };
  }, [last30Totals]);

  const alcoholThisWeek = useMemo(() => {
    // past 7 days sum (simple MVP)
    const keys = rangeKeysBackFromToday(7);
    let total = 0;
    for (const k of keys) total += Number(state.daily[k]?.alcoholDrinks || 0);
    return total;
  }, [state.daily]);

  const alcoholAvgPerWeek = useMemo(() => {
    // past 28 days / 4 weeks
    const keys = rangeKeysBackFromToday(28);
    let total = 0;
    for (const k of keys) total += Number(state.daily[k]?.alcoholDrinks || 0);
    return round1(total / 4);
  }, [state.daily]);

  // ------------------------
  // Modals state
  // ------------------------
  const [editSlotISO, setEditSlotISO] = useState(null);
  const [logModal, setLogModal] = useState({ open: false, slotISO: null, prefillName: "", prefillMacros: null });

const [editLogId, setEditLogId] = useState(null);

  const editSlot = editSlotISO ? state.planSlots[editSlotISO] : null;

  // For Log modal form
  const [logForm, setLogForm] = useState({ name: "", calories: "", proteinG: "", fiberG: "", qty: "1" });

function applyTemplateToLogForm(templateId) {
  const t = templatesById.get(templateId);
  if (!t) return;
  setLogForm((p) => ({
    ...p,
    name: t.name,
    calories: t.calories,
    proteinG: t.proteinG,
    fiberG: t.fiberG,
    qty: "1",
  }));
}

  useEffect(() => {
    if (!logModal.open) return;
    const name = logModal.prefillName || "";
    const macros = logModal.prefillMacros;
    setLogForm({
      name,
      calories: macros?.calories ?? "",
      proteinG: macros?.proteinG ?? "",
      fiberG: macros?.fiberG ?? "",
      qty: "1",
    });
  }, [logModal.open, logModal.prefillName, logModal.prefillMacros]);

  // ------------------------
  // Actions: Plan
  // ------------------------
  function setTab(tab) {
    updateState((prev) => ({ ...prev, ui: { ...prev.ui, tab } }));
  }

  function openEditSlot(slotISO) {
    setEditSlotISO(slotISO);
  }

  function updateSlot(slotISO, patch) {
    updateState((prev) => {
      const slot = prev.planSlots[slotISO];
      if (!slot) return prev;
      return {
        ...prev,
        planSlots: {
          ...prev.planSlots,
          [slotISO]: { ...slot, ...patch },
        },
      };
    });
  }

  function setSlotPlannedTemplate(slotISO, templateId) {
    updateSlot(slotISO, {
      planned: { kind: "template", templateId },
      locked: true,
      status: "Planned",
    });
  }

  function setSlotPlannedCustom(slotISO, name) {
    updateSlot(slotISO, {
      planned: { kind: "custom", name: name || "Custom", macros: null },
      locked: true,
      status: "Planned",
    });
  }

  function unlockSlot(slotISO) {
    updateSlot(slotISO, { locked: false });
  }

  function regenerateUnlocked() {
    updateState((prev) => {
      const planSlots = { ...prev.planSlots };

      // identify upcoming 6 times
      const upcoming = nextMealTimes(new Date(), 6);
      const upcomingKeys = upcoming.map((x) => iso(x.scheduledAt));

      // choose templates
      const templates = prev.templates || [];
      if (!templates.length) return prev;

      const favs = templates.filter((t) => t.favorite);
      const poolBase = favs.length ? favs : templates;

      let lastTemplateId = null;
      // look at planned among upcoming to avoid repeats
      for (const k of upcomingKeys) {
        const s = planSlots[k];
        if (s?.planned?.kind === "template") lastTemplateId = s.planned.templateId;
      }

      function pickTemplate(excludeId) {
        const nonRepeat = poolBase.filter((t) => t.id !== excludeId);
        const pool = nonRepeat.length ? nonRepeat : poolBase;
        return pool[Math.floor(Math.random() * pool.length)].id;
      }

      for (const k of upcomingKeys) {
        const s = planSlots[k];
        if (!s) continue;
        if (s.locked) continue;

        const nextId = pickTemplate(lastTemplateId);
        planSlots[k] = {
          ...s,
          planned: { kind: "template", templateId: nextId },
          status: "Planned",
        };
        lastTemplateId = nextId;
      }

      return { ...prev, planSlots };
    });
  }

  function skipMeal(slotISO) {
    updateSlot(slotISO, { status: "Skipped" });
  }

  function logAsEaten(slotISO) {
    const slot = state.planSlots[slotISO];
    if (!slot) return;

    const disp = slotPlannedDisplay(slot);
    if (!disp.title || disp.title === "—") return;

    // If macros are known (template), log immediately.
    if (disp.macros) {
      const entry = {
        id: uid("log"),
        timestampISO: iso(new Date()),
        slotScheduledAtISO: slotISO,
        name: disp.title,
        calories: Number(disp.macros.calories),
        proteinG: Number(disp.macros.proteinG),
        fiberG: Number(disp.macros.fiberG),
        qty: 1,
        source: slot.planned.kind,
      };

      updateState((prev) => ({
        ...prev,
        foodLogs: [entry, ...(prev.foodLogs || [])],
        planSlots: {
          ...prev.planSlots,
          [slotISO]: { ...prev.planSlots[slotISO], status: "Eaten" },
        },
      }));
      return;
    }

    // If macros unknown (custom/empty), open log modal prefilled
    setLogModal({
      open: true,
      slotISO,
      prefillName: disp.title === "Add templates in Settings → Meals" ? "" : disp.title,
      prefillMacros: null,
    });
  }

  function logDifferentFood(slotISO) {
    const slot = state.planSlots[slotISO];
    const disp = slot ? slotPlannedDisplay(slot) : null;
    setLogModal({
      open: true,
      slotISO,
      prefillName: disp?.title && disp.title !== "Add templates in Settings → Meals" ? disp.title : "",
      prefillMacros: disp?.macros || null,
    });
  }

  function submitLogModal() {
    const slotISO = logModal.slotISO;
    const name = (logForm.name || "").trim();
    const calories = Number(logForm.calories || 0);
    const proteinG = Number(logForm.proteinG || 0);
    const fiberG = Number(logForm.fiberG || 0);
    const qty = Number(logForm.qty || 1);

    if (!name) return;

    const entry = {
      id: uid("log"),
      timestampISO: iso(new Date()),
      slotScheduledAtISO: slotISO || null,
      name,
      calories,
      proteinG,
      fiberG,
      qty: clamp(qty, 0.25, 10),
      source: "manual",
    };

    updateState((prev) => {
      const planSlots = { ...prev.planSlots };
      if (slotISO && planSlots[slotISO]) {
        planSlots[slotISO] = { ...planSlots[slotISO], status: "Eaten" };
      }
      return {
        ...prev,
        foodLogs: [entry, ...(prev.foodLogs || [])],
        planSlots,
      };
    });

    setLogModal({ open: false, slotISO: null, prefillName: "", prefillMacros: null });
  }

function openEditLog(logId) {
  const entry = (state.foodLogs || []).find((x) => x.id === logId);
  if (!entry) return;

  setEditLogId(logId);
  setLogForm({
    name: entry.name ?? "",
    calories: entry.calories ?? "",
    proteinG: entry.proteinG ?? "",
    fiberG: entry.fiberG ?? "",
    qty: String(entry.qty ?? "1"),
  });
}

function saveEditedLog() {
  const logId = editLogId;
  if (!logId) return;

  const name = (logForm.name || "").trim();
  if (!name) return;

  const calories = Number(logForm.calories || 0);
  const proteinG = Number(logForm.proteinG || 0);
  const fiberG = Number(logForm.fiberG || 0);
  const qty = clamp(Number(logForm.qty || 1), 0.25, 10);

  updateState((prev) => ({
    ...prev,
    foodLogs: (prev.foodLogs || []).map((e) =>
      e.id === logId
        ? {
            ...e,
            name,
            calories,
            proteinG,
            fiberG,
            qty,
          }
        : e
    ),
  }));

  setEditLogId(null);
}

  function deleteLogEntry(logId) {
    updateState((prev) => ({
      ...prev,
      foodLogs: (prev.foodLogs || []).filter((x) => x.id !== logId),
    }));
  }

  // ------------------------
  // Actions: Daily metrics
  // ------------------------
  function updateDaily(k, patch) {
    updateState((prev) => {
      const current = prev.daily[k] || { weightLbs: "", waterL: 0, alcoholDrinks: 0 };
      return {
        ...prev,
        daily: {
          ...prev.daily,
          [k]: { ...current, ...patch },
        },
      };
    });
  }

  function addWater(deltaL) {
    const target = Number(state.profile.waterTargetL || 3);
    const current = Number(todayDaily.waterL || 0);
    const next = clamp(current + deltaL, 0, target * 2);
    updateDaily(todayKey, { waterL: round1(next) });
  }

  function resetWater() {
    updateDaily(todayKey, { waterL: 0 });
  }

  function addAlcohol(delta) {
    const current = Number(todayDaily.alcoholDrinks || 0);
    updateDaily(todayKey, { alcoholDrinks: clamp(current + delta, 0, 50) });
  }

  function setTodayWeight(val) {
    const x = val === "" ? "" : clamp(Number(val), 50, 600);
    updateDaily(todayKey, { weightLbs: x });
  }

  // ------------------------
  // Actions: Templates / Profile
  // ------------------------
  function addTemplate(t) {
    updateState((prev) => ({
      ...prev,
      templates: [{ ...t, id: uid("tmpl") }, ...(prev.templates || [])],
    }));
  }

  function updateTemplate(id, patch) {
    updateState((prev) => ({
      ...prev,
      templates: (prev.templates || []).map((t) => (t.id === id ? { ...t, ...patch } : t)),
    }));
  }

  function deleteTemplate(id) {
    updateState((prev) => {
      // If template is referenced in plan, leave plan intact but will show "Template missing"
      return { ...prev, templates: (prev.templates || []).filter((t) => t.id !== id) };
    });
  }

  // Template editor state (simple inline)
  const [newTemplate, setNewTemplate] = useState({ name: "", calories: "", proteinG: "", fiberG: "", favorite: true });

  function submitNewTemplate() {
    const name = (newTemplate.name || "").trim();
    if (!name) return;
    addTemplate({
      name,
      calories: clamp(Number(newTemplate.calories || 0), 0, 5000),
      proteinG: clamp(Number(newTemplate.proteinG || 0), 0, 400),
      fiberG: clamp(Number(newTemplate.fiberG || 0), 0, 200),
      favorite: !!newTemplate.favorite,
    });
    setNewTemplate({ name: "", calories: "", proteinG: "", fiberG: "", favorite: true });
    // Now that templates exist, ensure plan has autofill
    ensureNext6Slots();
  }

  function updateProfile(patch) {
    updateState((prev) => ({ ...prev, profile: { ...prev.profile, ...patch } }));
  }

  // ------------------------
  // Layout
  // ------------------------
  const containerStyle = {
    maxWidth: 640,
    margin: "0 auto",
    padding: 14,
    fontFamily:
      'system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, "Apple Color Emoji", "Segoe UI Emoji"',
    background: "#fafafa",
    minHeight: "100vh",
  };

  const headerStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 };

  return (
    <div style={containerStyle}>
      <div style={headerStyle}>
        <div>
          <div style={{ fontWeight: 900, fontSize: 18 }}>Food Goals</div>
          <div style={{ color: "#666", fontSize: 12 }}>3 meals/day • Next 6 planned</div>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <SmallButton tone="ghost" onClick={() => ensureNext6Slots()}>
            Refresh plan
          </SmallButton>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <TabButton active={state.ui.tab === "Plan"} onClick={() => setTab("Plan")}>
          Plan
        </TabButton>
        <TabButton active={state.ui.tab === "Log"} onClick={() => setTab("Log")}>
          Log
        </TabButton>
        <TabButton active={state.ui.tab === "Dashboard"} onClick={() => setTab("Dashboard")}>
          Dashboard
        </TabButton>
        <TabButton active={state.ui.tab === "Settings"} onClick={() => setTab("Settings")}>
          Settings
        </TabButton>
      </div>

      {state.ui.tab === "Plan" && (
        <>
          <Card
            title="Today"
            right={
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {calorieTarget ? <Pill text={`Target ${calorieTarget} cal`} tone="blue" /> : <Pill text="Set profile for target" />}
              </div>
            }
          >
            <MetricRow
              label="Calories"
              value={`${todayTotals.calories}${calorieTarget ? ` / ${calorieTarget}` : ""}`}
              sub={calorieTarget ? `${Math.max(0, calorieTarget - todayTotals.calories)} remaining` : "Enter age/sex/height/weight for a computed target (or set manual)."}
            />
            <MetricRow
              label="Protein"
              value={`${todayTotals.proteinG}g / ${state.profile.proteinTargetG}g`}
              sub={`${Math.max(0, Number(state.profile.proteinTargetG) - todayTotals.proteinG)}g remaining`}
            />
            <MetricRow
              label="Fiber"
              value={`${todayTotals.fiberG}g / ${state.profile.fiberTargetG}g`}
              sub={`${Math.max(0, Number(state.profile.fiberTargetG) - todayTotals.fiberG)}g remaining`}
            />
          </Card>

          <Card
            title="Next 6 meals"
            right={
              <div style={{ display: "flex", gap: 8 }}>
                <SmallButton tone="primary" onClick={regenerateUnlocked}>
                  Regenerate unlocked
                </SmallButton>
              </div>
            }
          >
            {upcomingSlots.length === 0 ? (
              <div style={{ color: "#666" }}>No upcoming meals found. Tap “Refresh plan”.</div>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {upcomingSlots.map((slot) => {
                  const dt = parseISO(slot.scheduledAtISO);
                  const disp = slotPlannedDisplay(slot);

                  const statusTone = slot.status === "Eaten" ? "green" : slot.status === "Skipped" ? "red" : "gray";
                  return (
                    <div
                      key={slot.scheduledAtISO}
                      style={{
                        border: "1px solid #e5e5e5",
                        borderRadius: 16,
                        padding: 12,
                        background: "#fff",
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
                        <div>
                          <div style={{ fontWeight: 900 }}>
                            {slot.mealType} • {formatDowDate(dt)} • {formatTime(dt)}
                          </div>
                          <div style={{ color: "#333", marginTop: 4, fontWeight: 800 }}>{disp.title}</div>
                          <div style={{ color: "#666", marginTop: 4, fontSize: 12 }}>
                            {disp.macros
                              ? `${disp.macros.calories} cal • ${disp.macros.proteinG}g protein • ${disp.macros.fiberG}g fiber`
                              : "Macros will be captured when you log (or use a template)."}
                          </div>
                        </div>

                        <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 8 }}>
                          <Pill text={slot.status} tone={statusTone} />
                          {slot.locked ? <Pill text="Locked" tone="blue" /> : <Pill text="Auto" />}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                        <SmallButton tone="primary" onClick={() => logAsEaten(slot.scheduledAtISO)}>
                          Log as eaten
                        </SmallButton>
                        <SmallButton onClick={() => logDifferentFood(slot.scheduledAtISO)}>Log different</SmallButton>
                        <SmallButton onClick={() => openEditSlot(slot.scheduledAtISO)}>Edit plan</SmallButton>
                        <SmallButton tone="danger" onClick={() => skipMeal(slot.scheduledAtISO)}>
                          Skip
                        </SmallButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card title="Quick daily tracking">
            <div style={{ display: "grid", gap: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                <div>
                  <div style={{ fontWeight: 900 }}>Water</div>
                  <div style={{ color: "#666", fontSize: 12 }}>
                    {todayDaily.waterL || 0} / {state.profile.waterTargetL} L
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <SmallButton onClick={() => addWater(0.25)}>+0.25</SmallButton>
                  <SmallButton onClick={() => addWater(0.5)}>+0.5</SmallButton>
                  <SmallButton onClick={() => addWater(1.0)}>+1.0</SmallButton>
                  <SmallButton tone="ghost" onClick={resetWater}>
                    Reset
                  </SmallButton>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                <div>
                  <div style={{ fontWeight: 900 }}>Alcohol</div>
                  <div style={{ color: "#666", fontSize: 12 }}>{todayDaily.alcoholDrinks || 0} drinks today</div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <SmallButton onClick={() => addAlcohol(-1)}>-1</SmallButton>
                  <SmallButton onClick={() => addAlcohol(+1)}>+1</SmallButton>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Pill text={`7d total: ${alcoholThisWeek}`} />
                    <Pill text={`avg/wk: ${alcoholAvgPerWeek}`} tone="blue" />
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center" }}>
                <div>
                  <div style={{ fontWeight: 900 }}>Weight</div>
                  <div style={{ color: "#666", fontSize: 12 }}>
                    Today: {todayDaily.weightLbs ? `${todayDaily.weightLbs} lb` : "not entered"}
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    value={todayDaily.weightLbs ?? ""}
                    onChange={(e) => setTodayWeight(e.target.value)}
                    inputMode="decimal"
                    placeholder="lbs"
                    style={{
                      width: 110,
                      padding: "10px 12px",
                      borderRadius: 12,
                      border: "1px solid #ddd",
                      fontSize: 16,
                    }}
                  />
                </div>
              </div>
            </div>
          </Card>
        </>
      )}

      {state.ui.tab === "Log" && (
        <>
          <Card title="Quick log (manual macros)">
            <div style={{ color: "#666", fontSize: 12, marginBottom: 10 }}>
              Use this if you ate something not in your plan, or if you want to log without choosing a meal slot.
            </div>
<div style={{ marginBottom: 10 }}>
  <div style={{ fontWeight: 800, marginBottom: 6 }}>Quick add from template</div>
  {(state.templates || []).length === 0 ? (
    <div style={{ color: "#666", fontSize: 12 }}>No templates yet — add some in Settings → Meals.</div>
  ) : (
    <select
      defaultValue=""
      onChange={(e) => {
        const id = e.target.value;
        if (!id) return;
        applyTemplateToLogForm(id);
        e.target.value = ""; // reset dropdown to placeholder
      }}
      style={{
        width: "100%",
        padding: "10px 12px",
        borderRadius: 12,
        border: "1px solid #ddd",
        fontSize: 16,
        background: "#fff",
      }}
    >
      <option value="">Select a template…</option>
      {(state.templates || [])
        .slice()
        .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name))
        .map((t) => (
          <option key={t.id} value={t.id}>
            {t.favorite ? "★ " : ""}
            {t.name} ({t.calories} cal)
          </option>
        ))}
    </select>
  )}
</div>

{/* One-tap quick buttons (favorites first) */}
<div style={{ marginBottom: 10 }}>
  <div style={{ fontWeight: 800, marginBottom: 6 }}>One-tap favorites</div>
  {(() => {
    const templates = (state.templates || [])
      .slice()
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name));

    const favorites = templates.filter((t) => t.favorite).slice(0, 6);
    const fallback = templates.slice(0, 6);
    const picks = favorites.length ? favorites : fallback;

    if (!picks.length) {
      return <div style={{ color: "#666", fontSize: 12 }}>No templates yet — add some in Settings → Meals.</div>;
    }

    return (
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {picks.map((t) => (
          <button
            key={t.id}
            onClick={() => applyTemplateToLogForm(t.id)}
            style={{
              padding: "8px 10px",
              borderRadius: 999,
              border: "1px solid #ddd",
              background: "#fff",
              fontWeight: 800,
            }}
          >
            {t.favorite ? "★ " : ""}
            {t.name}
          </button>
        ))}
      </div>
    );
  })()}
</div>

            <Input label="Food name" value={logForm.name} onChange={(v) => setLogForm((p) => ({ ...p, name: v }))} placeholder="e.g., turkey sandwich" />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Input
                label="Calories"
                value={logForm.calories}
                onChange={(v) => setLogForm((p) => ({ ...p, calories: v }))}
                type="number"
                placeholder="0"
              />
              <Input
                label="Quantity multiplier"
                rightHint="1 = normal serving"
                value={logForm.qty}
                onChange={(v) => setLogForm((p) => ({ ...p, qty: v }))}
                type="number"
                placeholder="1"
              />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Input
                label="Protein (g)"
                value={logForm.proteinG}
                onChange={(v) => setLogForm((p) => ({ ...p, proteinG: v }))}
                type="number"
                placeholder="0"
              />
              <Input
                label="Fiber (g)"
                value={logForm.fiberG}
                onChange={(v) => setLogForm((p) => ({ ...p, fiberG: v }))}
                type="number"
                placeholder="0"
              />
            </div>

            <div style={{ display: "flex", gap: 10 }}>
              <SmallButton
                tone="primary"
                onClick={() => {
                  // log unassigned
                  const name = (logForm.name || "").trim();
                  if (!name) return;
                  const entry = {
                    id: uid("log"),
                    timestampISO: iso(new Date()),
                    slotScheduledAtISO: null,
                    name,
                    calories: Number(logForm.calories || 0),
                    proteinG: Number(logForm.proteinG || 0),
                    fiberG: Number(logForm.fiberG || 0),
                    qty: clamp(Number(logForm.qty || 1), 0.25, 10),
                    source: "manual",
                  };
                  updateState((prev) => ({ ...prev, foodLogs: [entry, ...(prev.foodLogs || [])] }));
                  setLogForm({ name: "", calories: "", proteinG: "", fiberG: "", qty: "1" });
                }}
              >
                Add to log
              </SmallButton>
              <SmallButton tone="ghost" onClick={() => setLogForm({ name: "", calories: "", proteinG: "", fiberG: "", qty: "1" })}>
                Clear
              </SmallButton>
            </div>
          </Card>

          <Card title="Today’s log entries">
            {logsInDateKey(todayKey).length === 0 ? (
              <div style={{ color: "#666" }}>No entries yet today.</div>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {logsInDateKey(todayKey)
                  .sort((a, b) => parseISO(b.timestampISO) - parseISO(a.timestampISO))
                  .map((e) => (
                    <div
                      key={e.id}
                      style={{ border: "1px solid #e5e5e5", borderRadius: 16, padding: 12, background: "#fff" }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                        <div>
                          <div style={{ fontWeight: 900 }}>{e.name}</div>
                          <div style={{ color: "#666", fontSize: 12, marginTop: 3 }}>
                            {formatTime(parseISO(e.timestampISO))} • qty {e.qty}
                          </div>
                          <div style={{ color: "#333", fontSize: 12, marginTop: 6, fontWeight: 800 }}>
                            {Math.round(Number(e.calories) * Number(e.qty))} cal •{" "}
                            {Math.round(Number(e.proteinG) * Number(e.qty))}g protein •{" "}
                            {Math.round(Number(e.fiberG) * Number(e.qty))}g fiber
                          </div>
                        </div>
                        <div style={{ display: "flex", alignItems: "flex-start" }}>
                          <div style={{ display: "flex", gap: 8 }}>
  <SmallButton onClick={() => openEditLog(e.id)}>Edit</SmallButton>
  <SmallButton tone="danger" onClick={() => deleteLogEntry(e.id)}>
    Delete
  </SmallButton>
</div>
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </Card>
        </>
      )}

      {state.ui.tab === "Dashboard" && (
        <>
          <Card title="Today">
            <MetricRow
              label="Calories"
              value={`${todayTotals.calories}${calorieTarget ? ` / ${calorieTarget}` : ""}`}
              sub={calorieTarget ? `${Math.max(0, calorieTarget - todayTotals.calories)} remaining` : "Set profile (age/sex/height/weight) or set a manual target."}
            />
            <MetricRow label="Protein" value={`${todayTotals.proteinG}g / ${state.profile.proteinTargetG}g`} />
            <MetricRow label="Fiber" value={`${todayTotals.fiberG}g / ${state.profile.fiberTargetG}g`} />
          </Card>

          <Card title="Rolling averages">
            <MetricRow label="7-day avg calories" value={`${last7Avg.calories}`} />
            <MetricRow label="7-day avg protein" value={`${last7Avg.proteinG}g`} />
            <MetricRow label="7-day avg fiber" value={`${last7Avg.fiberG}g`} />
            <div style={{ height: 8 }} />
            <MetricRow label="30-day avg calories" value={`${last30Avg.calories}`} />
            <MetricRow label="30-day avg protein" value={`${last30Avg.proteinG}g`} />
            <MetricRow label="30-day avg fiber" value={`${last30Avg.fiberG}g`} />
          </Card>

          <Card title="Hydration & alcohol">
            <MetricRow label="Water today" value={`${todayDaily.waterL || 0} / ${state.profile.waterTargetL} L`} />
            <MetricRow label="Alcohol (7d total)" value={`${alcoholThisWeek}`} />
            <MetricRow label="Alcohol (avg/week, 28d)" value={`${alcoholAvgPerWeek}`} />
          </Card>

          <Card title="Weight">
            <MetricRow label="Today" value={todayDaily.weightLbs ? `${todayDaily.weightLbs} lb` : "—"} />
            <MetricRow label="Latest" value={latestWeight ? `${latestWeight} lb` : "—"} sub="Most recent value found (today, last 30 days, or start weight)." />
          </Card>
        </>
      )}

      {state.ui.tab === "Settings" && (
        <>
          <Card title="Profile & targets">
            <Input
              label="Height (inches)"
              rightHint="e.g., 70 = 5'10"
              value={state.profile.heightIn}
              onChange={(v) => updateProfile({ heightIn: clamp(Number(v || 0), 36, 96) })}
              type="number"
            />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Input
                label="Age"
                value={state.profile.age}
                onChange={(v) => updateProfile({ age: clamp(Number(v || 0), 10, 120) })}
                type="number"
              />
              <Select
                label="Sex"
                value={state.profile.sex}
                onChange={(v) => updateProfile({ sex: v })}
                options={["Unspecified", "Male", "Female"]}
              />
            </div>

            <Select
              label="Activity level"
              value={state.profile.activityLevel}
              onChange={(v) => updateProfile({ activityLevel: v })}
              options={["Sedentary", "Light", "Moderate", "Active"]}
              rightHint="Used for calorie target"
            />

            <Select
              label="Goal rate"
              value={state.profile.goalRate}
              onChange={(v) => updateProfile({ goalRate: v })}
              options={["Maintain", "Lose 0.5 lb/week", "Lose 1.0 lb/week", "Gain 0.5 lb/week", "Gain 1.0 lb/week"]}
            />

            <Input
              label="Manual calorie target (optional)"
              rightHint="Leave blank to compute"
              value={state.profile.manualCalorieTarget}
              onChange={(v) => updateProfile({ manualCalorieTarget: v })}
              type="number"
              placeholder="e.g., 2000"
            />

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <Input
                label="Protein target (g/day)"
                value={state.profile.proteinTargetG}
                onChange={(v) => updateProfile({ proteinTargetG: clamp(Number(v || 0), 0, 400) })}
                type="number"
              />
              <Input
                label="Fiber target (g/day)"
                value={state.profile.fiberTargetG}
                onChange={(v) => updateProfile({ fiberTargetG: clamp(Number(v || 0), 0, 200) })}
                type="number"
              />
            </div>

            <Input
              label="Water target (liters/day)"
              value={state.profile.waterTargetL}
              onChange={(v) => updateProfile({ waterTargetL: clamp(Number(v || 0), 0, 10) })}
              type="number"
            />

            <Input
              label="Start weight (optional)"
              rightHint="Used if no weight entries yet"
              value={state.profile.startWeightLbs}
              onChange={(v) => updateProfile({ startWeightLbs: v })}
              type="number"
              placeholder="lbs"
            />

            <div style={{ color: "#666", fontSize: 12, marginTop: 6 }}>
              Calorie target will show once you set <b>height, age, sex</b>, and have a <b>weight</b> (today or start weight),
              unless you set a manual target.
            </div>
          </Card>

          <Card title="Meals (templates)">
            <div style={{ color: "#666", fontSize: 12, marginBottom: 10 }}>
              Add the meals you actually eat. The planner pulls from these (favorites first).
            </div>

            <div style={{ border: "1px solid #eee", borderRadius: 16, padding: 12, background: "#fafafa", marginBottom: 12 }}>
              <div style={{ fontWeight: 900, marginBottom: 8 }}>Add template</div>
              <Input label="Name" value={newTemplate.name} onChange={(v) => setNewTemplate((p) => ({ ...p, name: v }))} placeholder="e.g., tuna salad wrap" />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Input
                  label="Calories"
                  value={newTemplate.calories}
                  onChange={(v) => setNewTemplate((p) => ({ ...p, calories: v }))}
                  type="number"
                />
                <label style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 28 }}>
                  <input
                    type="checkbox"
                    checked={newTemplate.favorite}
                    onChange={(e) => setNewTemplate((p) => ({ ...p, favorite: e.target.checked }))}
                  />
                  <span style={{ fontWeight: 800 }}>Favorite</span>
                </label>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <Input
                  label="Protein (g)"
                  value={newTemplate.proteinG}
                  onChange={(v) => setNewTemplate((p) => ({ ...p, proteinG: v }))}
                  type="number"
                />
                <Input
                  label="Fiber (g)"
                  value={newTemplate.fiberG}
                  onChange={(v) => setNewTemplate((p) => ({ ...p, fiberG: v }))}
                  type="number"
                />
              </div>
              <SmallButton tone="primary" onClick={submitNewTemplate}>
                Add template
              </SmallButton>
            </div>

            {(state.templates || []).length === 0 ? (
              <div style={{ color: "#666" }}>No templates yet — add a few above.</div>
            ) : (
              <div style={{ display: "grid", gap: 10 }}>
                {state.templates.map((t) => (
                  <div key={t.id} style={{ border: "1px solid #e5e5e5", borderRadius: 16, padding: 12, background: "#fff" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
                      <div>
                        <div style={{ fontWeight: 900 }}>{t.name}</div>
                        <div style={{ color: "#666", fontSize: 12, marginTop: 4 }}>
                          {t.calories} cal • {t.proteinG}g protein • {t.fiberG}g fiber
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <SmallButton
                          onClick={() => updateTemplate(t.id, { favorite: !t.favorite })}
                        >
                          {t.favorite ? "★ Favorite" : "☆ Fav"}
                        </SmallButton>
                        <SmallButton tone="danger" onClick={() => deleteTemplate(t.id)}>
                          Delete
                        </SmallButton>
                      </div>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
                      <Input
                        label="Calories"
                        value={t.calories}
                        onChange={(v) => updateTemplate(t.id, { calories: clamp(Number(v || 0), 0, 5000) })}
                        type="number"
                      />
                      <Input
                        label="Protein (g)"
                        value={t.proteinG}
                        onChange={(v) => updateTemplate(t.id, { proteinG: clamp(Number(v || 0), 0, 400) })}
                        type="number"
                      />
                      <Input
                        label="Fiber (g)"
                        value={t.fiberG}
                        onChange={(v) => updateTemplate(t.id, { fiberG: clamp(Number(v || 0), 0, 200) })}
                        type="number"
                      />
                      <Input
                        label="Name"
                        value={t.name}
                        onChange={(v) => updateTemplate(t.id, { name: v })}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <SmallButton onClick={() => ensureNext6Slots()}>Refresh plan slots</SmallButton>
              <SmallButton
                tone="ghost"
                onClick={() => {
                  if (!confirm("Reset ALL app data? This cannot be undone.")) return;
                  localStorage.removeItem(LS_KEY);
                  setState(loadState());
                  setEditSlotISO(null);
                  setLogModal({ open: false, slotISO: null, prefillName: "", prefillMacros: null });
                }}
              >
                Reset all data
              </SmallButton>
            </div>
          </Card>
        </>
      )}

      {/* Edit Slot Modal */}
      <Modal
        open={!!editSlotISO && !!editSlot}
        title={editSlot ? `Edit ${editSlot.mealType} plan` : "Edit plan"}
        onClose={() => setEditSlotISO(null)}
      >
        {editSlot && (
          <>
            <div style={{ color: "#666", fontSize: 12, marginBottom: 10 }}>
              Overwriting a slot locks it so auto-fill won’t change it unless you regenerate.
            </div>

            <Card title="Choose a template">
              {(state.templates || []).length === 0 ? (
                <div style={{ color: "#666" }}>Add templates in Settings → Meals.</div>
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  {(state.templates || [])
                    .slice()
                    .sort((a, b) => Number(b.favorite) - Number(a.favorite))
                    .map((t) => (
                      <button
                        key={t.id}
                        onClick={() => {
                          setSlotPlannedTemplate(editSlot.scheduledAtISO, t.id);
                          setEditSlotISO(null);
                        }}
                        style={{
                          textAlign: "left",
                          padding: 12,
                          borderRadius: 14,
                          border: "1px solid #e5e5e5",
                          background: "#fff",
                          fontWeight: 800,
                        }}
                      >
                        {t.favorite ? "★ " : ""}
                        {t.name}
                        <div style={{ color: "#666", fontSize: 12, marginTop: 4 }}>
                          {t.calories} cal • {t.proteinG}g protein • {t.fiberG}g fiber
                        </div>
                      </button>
                    ))}
                </div>
              )}
            </Card>

            <Card title="Or enter a custom plan name">
              <Input
                label="Custom meal name"
                value={editSlot.planned?.kind === "custom" ? (editSlot.planned.name || "") : ""}
                onChange={(v) => {
                  // live update draft is annoying; just store temp in slot? We'll do local ref:
                  // For MVP, set immediately (still editable)
                  setSlotPlannedCustom(editSlot.scheduledAtISO, v);
                }}
                placeholder="e.g., leftover chili"
              />
              <div style={{ color: "#666", fontSize: 12 }}>
                Custom plans don’t have macros until you log what you actually ate.
              </div>
            </Card>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              {editSlot.locked ? (
                <SmallButton
                  onClick={() => {
                    unlockSlot(editSlot.scheduledAtISO);
                  }}
                >
                  Unlock (allow auto-fill)
                </SmallButton>
              ) : (
                <SmallButton
                  onClick={() => {
                    updateSlot(editSlot.scheduledAtISO, { locked: true });
                  }}
                >
                  Lock
                </SmallButton>
              )}
              <SmallButton
                tone="ghost"
                onClick={() => {
                  setEditSlotISO(null);
                }}
              >
                Done
              </SmallButton>
            </div>
          </>
        )}
      </Modal>

      {/* Log Modal */}
      <Modal
        open={logModal.open}
        title={logModal.slotISO ? "Log food for this meal" : "Log food"}
        onClose={() => setLogModal({ open: false, slotISO: null, prefillName: "", prefillMacros: null })}
      >
        <Input label="Food name" value={logForm.name} onChange={(v) => setLogForm((p) => ({ ...p, name: v }))} placeholder="e.g., steak + potatoes" />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Input
            label="Calories"
            value={logForm.calories}
            onChange={(v) => setLogForm((p) => ({ ...p, calories: v }))}
            type="number"
            placeholder="0"
          />
          <Input
            label="Quantity multiplier"
            rightHint="1 = normal serving"
            value={logForm.qty}
            onChange={(v) => setLogForm((p) => ({ ...p, qty: v }))}
            type="number"
            placeholder="1"
          />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Input
            label="Protein (g)"
            value={logForm.proteinG}
            onChange={(v) => setLogForm((p) => ({ ...p, proteinG: v }))}
            type="number"
            placeholder="0"
          />
          <Input
            label="Fiber (g)"
            value={logForm.fiberG}
            onChange={(v) => setLogForm((p) => ({ ...p, fiberG: v }))}
            type="number"
            placeholder="0"
          />
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
          <SmallButton tone="primary" onClick={submitLogModal}>
            Save log
          </SmallButton>
          <SmallButton
            tone="ghost"
            onClick={() => setLogModal({ open: false, slotISO: null, prefillName: "", prefillMacros: null })}
          >
            Cancel
          </SmallButton>
        </div>
      </Modal>

{/* Edit Log Entry Modal */}
<Modal
  open={!!editLogId}
  title="Edit log entry"
  onClose={() => setEditLogId(null)}
>
  <Input
    label="Food name"
    value={logForm.name}
    onChange={(v) => setLogForm((p) => ({ ...p, name: v }))}
    placeholder="e.g., pizza"
  />
  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
    <Input
      label="Calories"
      value={logForm.calories}
      onChange={(v) => setLogForm((p) => ({ ...p, calories: v }))}
      type="number"
      placeholder="0"
    />
    <Input
      label="Quantity multiplier"
      rightHint="1 = normal serving"
      value={logForm.qty}
      onChange={(v) => setLogForm((p) => ({ ...p, qty: v }))}
      type="number"
      placeholder="1"
    />
  </div>
  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
    <Input
      label="Protein (g)"
      value={logForm.proteinG}
      onChange={(v) => setLogForm((p) => ({ ...p, proteinG: v }))}
      type="number"
      placeholder="0"
    />
    <Input
      label="Fiber (g)"
      value={logForm.fiberG}
      onChange={(v) => setLogForm((p) => ({ ...p, fiberG: v }))}
      type="number"
      placeholder="0"
    />
  </div>

  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
    <SmallButton tone="primary" onClick={saveEditedLog}>
      Save changes
    </SmallButton>
    <SmallButton tone="ghost" onClick={() => setEditLogId(null)}>
      Cancel
    </SmallButton>
  </div>
</Modal>

      <div style={{ color: "#888", fontSize: 12, marginTop: 16, textAlign: "center" }}>
        Tip: add this site to your iPhone Home Screen for an app-like experience.
      </div>
    </div>
  );
}