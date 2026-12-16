import { apiGet, apiPost, closeDrawer, esc, openDrawer, runTaskModal, showDialog, toast } from "./api.js";
import { icon } from "./icons.js";

const state = {
  search: "",
  filter: "all",
  viewMode: "cards", // cards | table
  selected: new Set(),
};

const SOURCE_LABELS = {
  manual: "手动锁定",
  official: "Steam 官方",
  steam_store: "Steam 商店",
  xiaoheihe: "小黑盒",
  local_dict: "内置词典",
  "3dm": "3DM",
  steamdb: "SteamDB",
  mymemory: "机翻",
  original: "已复原",
};

function filteredGames(appState) {
  const q = state.search.trim().toLowerCase();
  return (appState.data.games || []).filter((g) => {
    if (state.filter === "missing" && (g.has_zh || g.skipped)) return false;
    if (state.filter === "translated" && !g.has_zh) return false;
    if (state.filter === "locked" && !g.locked) return false;
    if (state.filter === "installed" && !g.installed) return false;
    if (state.filter === "drifted" && !g.drifted) return false;
    if (q) {
      const hay = `${g.effective_name} ${g.original_name} ${g.name} ${g.pinyin_key} ${g.appid}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function sourceBadge(g) {
  if (g.skipped) return `<span class="pill">已跳过</span>`;
  if (g.drifted) return `<span class="pill pill-amber">被覆盖</span>`;
  if (g.locked) return `<span class="pill pill-accent">已锁定</span>`;
  if (g.has_zh) return `<span class="pill pill-green">${esc(SOURCE_LABELS[g.source] || "中文")}</span>`;
  return `<span class="pill pill-amber">待汉化</span>`;
}

function coverHtml(g) {
  const initials = esc((g.effective_name || "?").slice(0, 2).toUpperCase());
  const isSel = state.selected.has(g.appid);
  return `
    <div class="cover-box">
      <img src="/api/cover/${g.appid}" loading="lazy" alt=""
           onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
      <div class="cover-fallback" style="display:none">${initials}</div>
      <div class="card-check" data-check="${g.appid}" title="选择此游戏">${isSel ? icon("check", 13) : ""}</div>
      <div class="cover-badges">${sourceBadge(g)}</div>
    </div>
  `;
}

async function openGameDrawer(appid, appState) {
  try {
    const info = await apiGet(`/api/game/${appid}/candidates`);
    renderDrawerContent(info, appState);
  } catch (err) {
    toast(err.message, "err");
  }
}

function renderDrawerContent(info, appState) {
  const cands = info.candidates || [];
  const candHtml = cands.length
    ? cands
        .map(
          (c, i) => `
        <div class="cand-item" data-cand-idx="${i}">
          <div class="flex-1">
            <div class="cand-main">${esc(c.name || "")}</div>
            <div class="cand-meta">
              ${esc(SOURCE_LABELS[c.source] || c.source || "")} · 置信度 ${Math.round(Number(c.confidence || 0) * 100)}%
            </div>
          </div>
          <button class="btn btn-sm btn-ghost">选用</button>
        </div>`
        )
        .join("")
    : `<div class="muted">暂无已缓存参考源，可点击上方按钮联网拉取多源候选。</div>`;

  openDrawer(
    info.zh_name || info.name,
    `AppID: ${info.appid} · 原名: ${info.original_name}`,
    `
      <div class="drawer-cover">
        <img src="/api/cover/${info.appid}" alt=""
             onerror="this.parentElement.style.display='none'" />
      </div>
      <div>
        <label class="field-label" for="drawer-zh-input">自定义中文游戏名（保存后自动锁定）</label>
        <div class="inline-row">
          <input id="drawer-zh-input" class="input flex-1" value="${esc(info.zh_name || "")}" placeholder="输入中文名称..." />
          <button id="drawer-save-btn" class="btn btn-primary">保存</button>
        </div>
      </div>
      <div class="inline-row" style="flex-wrap:wrap">
        <button id="drawer-fetch-btn" class="btn btn-sm">${icon("refreshCw", 14)}<span>联网抓取多源候选</span></button>
        <button id="drawer-unlock-btn" class="btn btn-sm btn-ghost">${icon(info.locked ? "unlock" : "lock", 14)}<span>${info.locked ? "解除锁定" : "锁定当前名"}</span></button>
        <button id="drawer-skip-btn" class="btn btn-sm btn-ghost">${info.skipped ? "取消跳过" : "跳过此游戏"}</button>
      </div>
      <div>
        <div class="field-label">多来源参考译名（点击直接选用）</div>
        <div class="cand-list" id="drawer-cand-list">${candHtml}</div>
      </div>
      ${
        info.tags?.length
          ? `<div><div class="field-label">Steam 标签</div><div class="chip-list">${info.tags
              .slice(0, 12)
              .map((t) => `<span class="pill">${esc(t)}</span>`)
              .join("")}</div></div>`
          : ""
      }
    `
  );

  document.getElementById("drawer-save-btn").onclick = async () => {
    const val = document.getElementById("drawer-zh-input").value.trim();
    try {
      await apiPost(`/api/game/${info.appid}/name`, { zh_name: val, source: "manual", locked: Boolean(val) });
      toast("已保存中文名（点击“写入 Steam”生效）");
      await appState.refresh();
      closeDrawer();
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.getElementById("drawer-fetch-btn").onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "正在抓取...";
    try {
      const fresh = await apiPost(`/api/game/${info.appid}/fetch`, {});
      toast("已更新参考源候选");
      await appState.refresh();
      renderDrawerContent(fresh, appState);
    } catch (err) {
      toast(err.message, "err");
      btn.disabled = false;
      btn.innerHTML = `${icon("refreshCw", 14)}<span>联网抓取多源候选</span>`;
    }
  };

  document.getElementById("drawer-unlock-btn").onclick = async () => {
    try {
      const fresh = await apiPost(`/api/game/${info.appid}/name`, { locked: !info.locked });
      await appState.refresh();
      renderDrawerContent(fresh, appState);
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.getElementById("drawer-skip-btn").onclick = async () => {
    try {
      const fresh = await apiPost(`/api/game/${info.appid}/name`, { skipped: !info.skipped });
      await appState.refresh();
      renderDrawerContent(fresh, appState);
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.querySelectorAll("#drawer-cand-list .cand-item").forEach((el) => {
    el.onclick = async () => {
      const idx = Number(el.dataset.candIdx);
      const chosen = cands[idx];
      if (!chosen?.name) return;
      try {
        await apiPost(`/api/game/${info.appid}/name`, {
          zh_name: chosen.name,
          source: chosen.source || "manual",
          locked: true,
        });
        toast(`已选用：${chosen.name}`);
        await appState.refresh();
        closeDrawer();
      } catch (err) {
        toast(err.message, "err");
      }
    };
  });
}

export function renderGamesView(container, appState) {
  const games = filteredGames(appState);
  const settings = appState.data.settings || {};

  container.innerHTML = `
    <div class="toolbar">
      <div class="search-wrap">
        <span class="search-icon">${icon("search", 15)}</span>
        <input id="games-search" class="input search-input" placeholder="搜索游戏名 / 英文 / 拼音 / AppID..." value="${esc(state.search)}" />
      </div>
      <select id="games-filter" class="select">
        <option value="all" ${state.filter === "all" ? "selected" : ""}>全部游戏</option>
        <option value="missing" ${state.filter === "missing" ? "selected" : ""}>待汉化</option>
        <option value="translated" ${state.filter === "translated" ? "selected" : ""}>已有中文名</option>
        <option value="locked" ${state.filter === "locked" ? "selected" : ""}>已手动锁定</option>
        <option value="installed" ${state.filter === "installed" ? "selected" : ""}>已安装</option>
        <option value="drifted" ${state.filter === "drifted" ? "selected" : ""}>被 Steam 覆盖</option>
      </select>
      <div class="segmented" id="games-view-toggle" role="group" aria-label="视图切换">
        <button data-mode="cards" class="${state.viewMode === "cards" ? "active" : ""}">${icon("layoutGrid", 14)}<span>卡片</span></button>
        <button data-mode="table" class="${state.viewMode === "table" ? "active" : ""}">${icon("list", 14)}<span>列表</span></button>
      </div>
      <div class="toolbar-spacer"></div>
      <label class="checkbox-label" title="写入中文名时同步写入 Steam 原生 sortas 拼音排序键，让库内游戏也按拼音 A-Z 排序">
        <input type="checkbox" id="chk-sortas" ${settings.write_sortas ? "checked" : ""} /> 写入拼音排序键
      </label>
      <label class="checkbox-label" title="写入后把 appinfo 缓存设为只读，防止 Steam 重启覆盖中文名">
        <input type="checkbox" id="chk-lock" ${settings.lock_appinfo ? "checked" : ""} /> 写入后只读锁定
      </label>
      <button id="btn-fetch-missing" class="btn">${icon("sparkles", 14)}<span>一键抓取缺失中文名</span></button>
      <button id="btn-apply-names" class="btn btn-primary">
        ${icon("check", 14)}
        <span>${state.selected.size ? `写入选中 (${state.selected.size}) 到 Steam` : "写入全部中文名到 Steam"}</span>
      </button>
    </div>
    <div class="scroll-area" id="games-list-host"></div>
  `;

  const host = document.getElementById("games-list-host");
  if (!games.length) {
    host.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icon("inbox", 20)}</div>
        <h3 class="empty-state-title">没有匹配的游戏</h3>
        <p class="empty-state-desc">尝试调整搜索关键词或切换筛选条件查看库内全部游戏。</p>
      </div>`;
  } else if (state.viewMode === "cards") {
    host.innerHTML = `<div class="games-grid">${games
      .map(
        (g) => `
      <div class="game-card ${state.selected.has(g.appid) ? "selected" : ""}" data-appid="${g.appid}">
        ${coverHtml(g)}
        <div class="card-body">
          <div class="card-title" title="${esc(g.effective_name)}">${esc(g.effective_name)}</div>
          <div class="card-sub" title="${esc(g.original_name)}">${esc(g.original_name)}</div>
          <div class="card-meta">
            <span>${g.installed ? "已安装" : "未安装"} · ${Math.round(((g.playtime_minutes || 0) / 60) * 10) / 10}h</span>
            <span class="mono">#${g.appid}</span>
          </div>
        </div>
      </div>`
      )
      .join("")}</div>`;
  } else {
    host.innerHTML = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:36px"><input type="checkbox" id="tbl-check-all" /></th>
              <th style="width:72px">封面</th>
              <th>当前显示 / 中文名</th>
              <th>原名</th>
              <th style="width:110px">状态</th>
              <th style="width:92px">时长</th>
              <th style="width:84px">操作</th>
            </tr>
          </thead>
          <tbody>
            ${games
              .map(
                (g) => `
              <tr class="${state.selected.has(g.appid) ? "selected" : ""}" data-appid="${g.appid}">
                <td><input type="checkbox" class="row-chk" data-appid="${g.appid}" ${state.selected.has(g.appid) ? "checked" : ""} /></td>
                <td><img class="row-thumb" src="/api/cover/${g.appid}" loading="lazy" alt="" onerror="this.style.visibility='hidden'" /></td>
                <td class="row-title">${esc(g.effective_name)}</td>
                <td class="row-sub">${esc(g.original_name)}</td>
                <td>${sourceBadge(g)}</td>
                <td class="row-sub">${Math.round(((g.playtime_minutes || 0) / 60) * 10) / 10} 小时</td>
                <td><button class="btn btn-sm btn-ghost btn-edit-game" data-appid="${g.appid}">${icon("edit3", 13)}<span>编辑</span></button></td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  }

  const searchInput = document.getElementById("games-search");
  searchInput.oninput = (e) => {
    state.search = e.target.value;
    renderGamesView(container, appState);
    const el = document.getElementById("games-search");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  document.getElementById("games-filter").onchange = (e) => {
    state.filter = e.target.value;
    renderGamesView(container, appState);
  };

  document.querySelectorAll("#games-view-toggle button").forEach((btn) => {
    btn.onclick = () => {
      state.viewMode = btn.dataset.mode;
      renderGamesView(container, appState);
    };
  });

  document.getElementById("chk-sortas").onchange = async (e) => {
    await apiPost("/api/settings", { write_sortas: e.target.checked }).catch(() => {});
    appState.data.settings.write_sortas = e.target.checked;
  };
  document.getElementById("chk-lock").onchange = async (e) => {
    await apiPost("/api/settings", { lock_appinfo: e.target.checked }).catch(() => {});
    appState.data.settings.lock_appinfo = e.target.checked;
  };

  document.getElementById("btn-fetch-missing").onclick = async () => {
    try {
      const appids = state.selected.size ? Array.from(state.selected) : null;
      const { task_id } = await apiPost("/api/translate/start", { appids, use_network: true });
      runTaskModal("多源自动抓取中文游戏名", task_id, () => appState.refresh());
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.getElementById("btn-apply-names").onclick = async () => {
    const dlg = await showDialog({
      title: "确认写入中文名到 Steam",
      bodyHtml: `
        <p>
          将自动先备份当前 Steam 缓存，必要时临时重启 Steam 使中文名生效。
          ${document.getElementById("chk-sortas").checked ? "<br>同时将同步写入 <strong>sortas 拼音排序键</strong>，让游戏列表按拼音 A-Z 排。" : ""}
        </p>`,
      confirmText: "开始写入",
    });
    if (!dlg) return;
    try {
      const { task_id } = await apiPost("/api/apply/names", {
        appids: state.selected.size ? Array.from(state.selected) : null,
        lock_appinfo: document.getElementById("chk-lock").checked,
        write_sortas: document.getElementById("chk-sortas").checked,
      });
      runTaskModal("写入中文游戏名到 Steam", task_id, () => {
        state.selected.clear();
        appState.refresh();
      });
    } catch (err) {
      toast(err.message, "err");
    }
  };

  host.querySelectorAll(".game-card").forEach((card) => {
    const appid = Number(card.dataset.appid);
    card.onclick = (e) => {
      if (e.target.closest("[data-check]") || e.ctrlKey || e.metaKey) {
        if (state.selected.has(appid)) state.selected.delete(appid);
        else state.selected.add(appid);
        renderGamesView(container, appState);
        return;
      }
      openGameDrawer(appid, appState);
    };
  });

  host.querySelectorAll(".row-chk").forEach((chk) => {
    chk.onchange = () => {
      const appid = Number(chk.dataset.appid);
      if (chk.checked) state.selected.add(appid);
      else state.selected.delete(appid);
      renderGamesView(container, appState);
    };
  });

  const checkAll = document.getElementById("tbl-check-all");
  if (checkAll) {
    checkAll.checked = games.length > 0 && games.every((g) => state.selected.has(g.appid));
    checkAll.onchange = () => {
      if (checkAll.checked) games.forEach((g) => state.selected.add(g.appid));
      else games.forEach((g) => state.selected.delete(g.appid));
      renderGamesView(container, appState);
    };
  }

  host.querySelectorAll(".btn-edit-game").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      openGameDrawer(Number(btn.dataset.appid), appState);
    };
  });
}
