// API client, background task runner modal, modal dialogs, and toast helpers.

import { icon } from "./icons.js";

const TOKEN = document.querySelector('meta[name="tidy-token"]')?.content || "";

export function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function skeletonCards(count = 8) {
  return `<div class="skeleton-grid">${Array.from({ length: count })
    .map(
      () => `
    <div class="skeleton-card">
      <div class="skeleton-thumb"></div>
      <div class="skeleton-line"></div>
      <div class="skeleton-line short"></div>
    </div>`
    )
    .join("")}</div>`;
}

export function skeletonRows(count = 6) {
  return `<div class="skeleton-list">${Array.from({ length: count })
    .map(() => `<div class="skeleton-row"></div>`)
    .join("")}</div>`;
}

export function toast(message, type = "ok") {
  const box = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `${icon(type === "err" ? "alertCircle" : "check", 15)}<span>${esc(message)}</span>`;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s";
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

export async function apiGet(url) {
  const resp = await fetch(url, {
    headers: { "X-Tidy-Token": TOKEN },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

export async function apiPost(url, body = {}) {
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tidy-Token": TOKEN,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

export function runTaskModal(title, taskId, onDone) {
  const modal = document.getElementById("task-modal");
  const titleEl = document.getElementById("task-title");
  const pillEl = document.getElementById("task-status-pill");
  const barEl = document.getElementById("task-progress-bar");
  const msgEl = document.getElementById("task-message");
  const logEl = document.getElementById("task-log");
  const cancelBtn = document.getElementById("task-cancel");
  const closeBtn = document.getElementById("task-close");

  titleEl.textContent = title;
  pillEl.textContent = "进行中";
  pillEl.className = "pill pill-accent";
  barEl.style.width = "10%";
  msgEl.textContent = "正在启动任务...";
  logEl.textContent = "";
  cancelBtn.classList.remove("hidden");
  cancelBtn.disabled = false;
  closeBtn.classList.add("hidden");
  modal.classList.remove("hidden");

  let stopped = false;

  cancelBtn.onclick = async () => {
    cancelBtn.disabled = true;
    await apiPost(`/api/tasks/${taskId}/cancel`).catch(() => {});
    msgEl.textContent = "已请求取消，等待当前步骤结束...";
  };

  closeBtn.onclick = () => {
    stopped = true;
    modal.classList.add("hidden");
    if (onDone) onDone();
  };

  async function poll() {
    if (stopped) return;
    try {
      const st = await apiGet(`/api/tasks/${taskId}`);
      msgEl.textContent = st.message || "处理中...";
      logEl.textContent = (st.logs || []).join("\n");
      logEl.scrollTop = logEl.scrollHeight;

      if (st.progress_total > 0) {
        const pct = Math.min(100, Math.round((st.progress_done / st.progress_total) * 100));
        barEl.style.width = `${Math.max(6, pct)}%`;
      } else if (st.status === "running") {
        barEl.style.width = "45%";
      }

      if (st.status === "done") {
        barEl.style.width = "100%";
        pillEl.textContent = "已完成";
        pillEl.className = "pill pill-green";
        cancelBtn.classList.add("hidden");
        closeBtn.classList.remove("hidden");
        return;
      }
      if (st.status === "error") {
        barEl.style.width = "100%";
        pillEl.textContent = "失败";
        pillEl.className = "pill pill-red";
        msgEl.textContent = st.error || "执行失败";
        cancelBtn.classList.add("hidden");
        closeBtn.classList.remove("hidden");
        return;
      }
    } catch (err) {
      pillEl.textContent = "通信错误";
      pillEl.className = "pill pill-red";
      msgEl.textContent = err.message;
      cancelBtn.classList.add("hidden");
      closeBtn.classList.remove("hidden");
      return;
    }
    setTimeout(poll, 450);
  }

  poll();
}

export function showDialog({ title, bodyHtml, confirmText = "确认", cancelText = "取消", danger = false }) {
  return new Promise((resolve) => {
    const modal = document.getElementById("dialog-modal");
    document.getElementById("dialog-title").textContent = title;
    const bodyEl = document.getElementById("dialog-body");
    bodyEl.innerHTML = bodyHtml;
    const actions = document.getElementById("dialog-actions");
    actions.innerHTML = `
      <button class="btn btn-ghost" id="dlg-cancel">${esc(cancelText)}</button>
      <button class="btn ${danger ? "btn-danger" : "btn-primary"}" id="dlg-ok">${esc(confirmText)}</button>
    `;
    modal.classList.remove("hidden");

    const close = (val) => {
      modal.classList.add("hidden");
      resolve(val);
    };
    document.getElementById("dlg-cancel").onclick = () => close(null);
    document.getElementById("dlg-ok").onclick = () => close(bodyEl);
  });
}

export function openDrawer(title, subtitle, bodyHtml) {
  document.getElementById("drawer-title").textContent = title;
  document.getElementById("drawer-sub").textContent = subtitle || "";
  document.getElementById("drawer-body").innerHTML = bodyHtml;
  document.getElementById("drawer-backdrop").classList.remove("hidden");
  document.getElementById("detail-drawer").classList.remove("hidden");
}

export function closeDrawer() {
  document.getElementById("drawer-backdrop").classList.add("hidden");
  document.getElementById("detail-drawer").classList.add("hidden");
}
