import { apiGet, apiPost, closeDrawer, esc, toast } from "./api.js";
import { icon } from "./icons.js";
import { getResolvedTheme, onThemeChange, toggleLightDark } from "./theme.js";
import { renderGamesView } from "./games_view.js";
import { renderClassifyView, resetClassifyDraft } from "./classify_view.js";
import { renderSortView, resetSortPreview } from "./sort_view.js";
import { renderSafetyView } from "./safety_view.js";

const TAB_META = {
  games: {
    title: "游戏名汉化",
    desc: "多源抓取中文名，支持手动锁定与原生 sortas 拼音排序键",
  },
  classify: {
    title: "分类与系列",
    desc: "同系列归入中文系列夹、独立游戏同名建夹，支持按类型/厂商/时长方案",
  },
  sort: {
    title: "收藏夹排序",
    desc: "一键按拼音首字母排序、自由拖拽、增删游戏与无损还原原名",
  },
  safety: {
    title: "守护与备份",
    desc: "防覆盖只读锁定、自动备份还原、多账号切换与方案迁移",
  },
};

const appState = {
  activeTab: "games",
  data: null,
  async refresh() {
    const payload = await apiGet("/api/bootstrap");
    this.data = payload;
    updateChrome();
    renderActiveTab();
  },
};

function updateThemeButton() {
  const btn = document.getElementById("btn-theme-toggle");
  if (!btn) return;
  const resolved = getResolvedTheme();
  const isDark = resolved === "dark";
  btn.innerHTML = icon(isDark ? "sun" : "moon", 16);
  const label = isDark ? "切换为浅色主题" : "切换为深色主题";
  btn.title = label;
  btn.setAttribute("aria-label", label);
}

function updateChrome() {
  const data = appState.data;
  const st = data?.stats || {};
  document.getElementById("badge-missing").textContent = String(st.missing_zh ?? 0);
  document.getElementById("badge-uncat").textContent = String(st.uncategorized_games ?? 0);
  document.getElementById("badge-cols").textContent = String(st.static_collections ?? 0);

  const driftEl = document.getElementById("badge-drift");
  driftEl.textContent = String(st.drifted_games ?? 0);
  driftEl.classList.toggle("hidden", !(st.drifted_games > 0));

  const env = data?.env;
  const accSel = document.getElementById("account-select");
  const envEl = document.getElementById("env-status");
  if (env) {
    accSel.innerHTML = (env.accounts || [])
      .map(
        (a) =>
          `<option value="${esc(a.id)}" ${a.active ? "selected" : ""}>${esc(a.persona)} (${esc(a.id)})</option>`
      )
      .join("");
    envEl.innerHTML = `
      <div class="truncate" title="${esc(env.steam_root)}">目录：${esc(env.steam_root)}</div>
      <div class="status-line">
        <span class="status-dot ${env.steam_running ? "online" : ""}"></span>
        <span class="truncate">${env.steam_running ? "Steam 运行中" : "Steam 未运行"} · ${esc(env.cache_desc)}</span>
      </div>
    `;
  } else {
    accSel.innerHTML = `<option>未检测到账号</option>`;
    envEl.textContent = data?.error || "未检测到 Steam";
  }

  document.getElementById("topbar-stats").innerHTML = env
    ? `
      <span class="stat-chip">游戏<strong>${st.total_games ?? 0}</strong></span>
      <span class="stat-chip">已汉化<strong>${st.translated_games ?? 0}</strong></span>
      <span class="stat-chip">收藏夹<strong>${st.static_collections ?? 0}</strong></span>
    `
    : "";
}

function renderActiveTab() {
  const meta = TAB_META[appState.activeTab];
  document.getElementById("page-title").textContent = meta.title;
  document.getElementById("page-desc").textContent = meta.desc;

  document.querySelectorAll("#nav-menu .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === appState.activeTab);
  });

  const ws = document.getElementById("workspace");
  if (!appState.data?.ok && appState.activeTab !== "safety") {
    ws.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icon("folderOpen", 20)}</div>
        <h3 class="empty-state-title">未检测到 Steam 安装目录</h3>
        <p class="empty-state-desc">${esc(appState.data?.error || "请前往「守护与备份」手动指定 Steam 安装目录")}</p>
        <button class="btn btn-primary" id="btn-go-safety">前往设置目录</button>
      </div>
    `;
    document.getElementById("btn-go-safety").onclick = () => {
      appState.activeTab = "safety";
      renderActiveTab();
    };
    return;
  }

  if (appState.activeTab === "games") {
    renderGamesView(ws, appState);
  } else if (appState.activeTab === "classify") {
    renderClassifyView(ws, appState);
  } else if (appState.activeTab === "sort") {
    renderSortView(ws, appState);
  } else if (appState.activeTab === "safety") {
    renderSafetyView(ws, appState);
  }
}

async function init() {
  updateThemeButton();
  onThemeChange(() => updateThemeButton());

  const themeBtn = document.getElementById("btn-theme-toggle");
  if (themeBtn) {
    themeBtn.onclick = () => {
      const next = toggleLightDark();
      toast(next === "dark" ? "已切换为深色主题" : "已切换为浅色主题");
    };
  }

  document.querySelectorAll("#nav-menu .nav-item").forEach((btn) => {
    btn.onclick = () => {
      appState.activeTab = btn.dataset.tab;
      if (appState.activeTab === "sort") resetSortPreview();
      renderActiveTab();
    };
  });

  document.getElementById("drawer-close").onclick = closeDrawer;
  document.getElementById("drawer-backdrop").onclick = closeDrawer;

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      const drawer = document.getElementById("detail-drawer");
      if (drawer && !drawer.classList.contains("hidden")) {
        closeDrawer();
      }
    }
  });

  document.getElementById("account-select").onchange = async (e) => {
    const account = e.target.value;
    try {
      appState.data = await apiPost("/api/rescan", { account });
      resetClassifyDraft();
      resetSortPreview();
      updateChrome();
      renderActiveTab();
      toast("已切换 Steam 账号");
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.getElementById("btn-global-refresh").onclick = async () => {
    try {
      appState.data = await apiPost("/api/rescan", {});
      resetClassifyDraft();
      resetSortPreview();
      updateChrome();
      renderActiveTab();
      toast("已重新扫描 Steam 库");
    } catch (err) {
      toast(err.message, "err");
    }
  };

  try {
    await appState.refresh();
  } catch (err) {
    document.getElementById("workspace").innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icon("alertCircle", 20)}</div>
        <h3 class="empty-state-title">初始化失败</h3>
        <p class="empty-state-desc">${esc(err.message)}</p>
      </div>
    `;
  }
}

init();
