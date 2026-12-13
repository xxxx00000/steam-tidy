import { apiGet, apiPost, closeDrawer, esc, toast } from "./api.js";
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
    title: "分类与系列自动分组",
    desc: "同系列自动拉入中文收藏夹、单作独立同名建夹，或极速拖拽手动分类",
  },
  sort: {
    title: "收藏夹排序管理",
    desc: "一键按中文拼音首字母 A–Z 排序或自由拖拽，支持无损还原纯原名",
  },
  safety: {
    title: "守护与备份",
    desc: "防 Steam 覆盖只读锁定、自动备份还原、多账号与方案迁移",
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
      <div>Steam：${esc(env.steam_root)}</div>
      <div>${env.steam_running ? "● Steam 运行中" : "○ Steam 未运行"} · ${esc(env.cache_desc)}</div>
    `;
  } else {
    accSel.innerHTML = `<option>未检测到账号</option>`;
    envEl.textContent = data?.error || "未检测到 Steam";
  }

  document.getElementById("topbar-stats").innerHTML = env
    ? `
      <span class="stat-chip">库内游戏<strong>${st.total_games ?? 0}</strong></span>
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
        <h3 style="color:var(--text-0)">未检测到 Steam 安装目录</h3>
        <p>${esc(appState.data?.error || "请前往「守护与备份」手动指定 Steam 目录")}</p>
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
  document.querySelectorAll("#nav-menu .nav-item").forEach((btn) => {
    btn.onclick = () => {
      appState.activeTab = btn.dataset.tab;
      if (appState.activeTab === "sort") resetSortPreview();
      renderActiveTab();
    };
  });

  document.getElementById("drawer-close").onclick = closeDrawer;
  document.getElementById("drawer-backdrop").onclick = closeDrawer;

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
    document.getElementById("workspace").innerHTML = `<div class="empty-state">初始化失败：${esc(err.message)}</div>`;
  }
}

init();
