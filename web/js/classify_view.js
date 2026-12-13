import { apiPost, esc, runTaskModal, showDialog, toast } from "./api.js";

const state = {
  subTab: "series", // series | manual
  // Series auto-grouper state
  scope: "all",
  ignoreHidden: true,
  standaloneMode: "own_name",
  seriesSuffix: "",
  autoSort: true,
  prefixStyle: "letter_numeric",
  replaceAllStatic: false,
  overrides: {}, // {appidStr: forcedName}
  preview: null,
  seriesSearch: "",
  // Manual classify workbench draft state
  draftCols: null, // [{id, name, clean_name, appids: [...]}]
  deletedIds: new Set(),
  dirty: false,
  activeCol: "__all__", // __all__ | __uncat__ | colId
  manualSearch: "",
  manualFilter: "all", // all | installed | unplayed | uncat
  selectedGames: new Set(),
};

function ensureDraft(appState) {
  if (!state.draftCols) {
    state.draftCols = (appState.data.collections?.static || []).map((c) => ({
      id: c.id,
      name: c.name,
      clean_name: c.clean_name,
      appids: [...c.appids],
    }));
    state.deletedIds = new Set();
    state.dirty = false;
  }
}

export function resetClassifyDraft() {
  state.draftCols = null;
  state.deletedIds = new Set();
  state.dirty = false;
  state.preview = null;
}

async function fetchSeriesPreview() {
  state.preview = await apiPost("/api/series/preview", {
    scope: state.scope,
    ignore_hidden: state.ignoreHidden,
    standalone_mode: state.standaloneMode,
    series_suffix: state.seriesSuffix,
    overrides: state.overrides,
  });
}

function renderSeriesSubTab(host, appState, rerender) {
  const prev = state.preview;
  if (!prev) {
    host.innerHTML = `<div class="empty-state">正在分析游戏库系列结构...</div>`;
    fetchSeriesPreview()
      .then(rerender)
      .catch((err) => {
        host.innerHTML = `<div class="empty-state">分析失败：${esc(err.message)}</div>`;
      });
    return;
  }

  const q = state.seriesSearch.trim().toLowerCase();
  const seriesList = (prev.series || []).filter(
    (g) => !q || g.name.toLowerCase().includes(q) || g.games.some((x) => x.display_name.toLowerCase().includes(q))
  );
  const soloList = (prev.standalone || []).filter(
    (g) => !q || g.name.toLowerCase().includes(q)
  );
  const st = prev.stats || {};

  host.innerHTML = `
    <div class="toolbar">
      <select id="sg-scope" class="select">
        <option value="all" ${state.scope === "all" ? "selected" : ""}>处理全部游戏</option>
        <option value="uncategorized" ${state.scope === "uncategorized" ? "selected" : ""}>仅处理未分类游戏</option>
      </select>
      <select id="sg-solo" class="select">
        <option value="own_name" ${state.standaloneMode === "own_name" ? "selected" : ""}>单作游戏 → 以自身中文名建夹</option>
        <option value="skip" ${state.standaloneMode === "skip" ? "selected" : ""}>仅生成多作系列夹（跳过单作）</option>
      </select>
      <select id="sg-suffix" class="select">
        <option value="" ${state.seriesSuffix === "" ? "selected" : ""}>系列名不加后缀（如：生化危机）</option>
        <option value="系列" ${state.seriesSuffix === "系列" ? "selected" : ""}>系列名加后缀（如：生化危机系列）</option>
      </select>
      <label class="checkbox-label">
        <input type="checkbox" id="sg-ignore-hidden" ${state.ignoreHidden ? "checked" : ""} /> 忽略已隐藏
      </label>
      <input id="sg-search" class="input" style="width:180px" placeholder="筛选预览..." value="${esc(state.seriesSearch)}" />
      <div class="toolbar-spacer"></div>
      <label class="checkbox-label" title="应用后同时把所有收藏夹按拼音首字母排序">
        <input type="checkbox" id="sg-autosort" ${state.autoSort ? "checked" : ""} /> 联动首字母排序
      </label>
      <select id="sg-prefix" class="select ${state.autoSort ? "" : "hidden"}">
        <option value="letter_numeric" ${state.prefixStyle === "letter_numeric" ? "selected" : ""}>A01. 首字母+序号</option>
        <option value="numeric" ${state.prefixStyle === "numeric" ? "selected" : ""}>01. 纯数字序号</option>
        <option value="letter" ${state.prefixStyle === "letter" ? "selected" : ""}>A - 简洁首字母</option>
        <option value="none" ${state.prefixStyle === "none" ? "selected" : ""}>纯中文原名</option>
      </select>
      <label class="checkbox-label" title="勾选后将用此方案替换掉 Steam 里原有的全部静态收藏夹（保留动态收藏集和我的最爱）">
        <input type="checkbox" id="sg-replace" ${state.replaceAllStatic ? "checked" : ""} /> 替换旧静态收藏夹
      </label>
      <button id="sg-apply" class="btn btn-primary">应用分组到 Steam (${(prev.series?.length || 0) + (prev.standalone?.length || 0)})</button>
    </div>

    <div class="scroll-area">
      ${
        st.needs_zh_count > 0
          ? `<div class="banner banner-warn">
              <div>
                <strong>发现 ${st.needs_zh_count} 个分组当前为英文名称</strong>
                <span style="margin-left:8px;opacity:0.9">为保证收藏夹全中文，建议先一键抓取缺失游戏中文名，再生成分组。</span>
              </div>
              <button id="sg-go-translate" class="btn btn-sm btn-warn">立即一键汉化缺失游戏</button>
            </div>`
          : `<div class="banner banner-info">
              <div>已全部采用中文命名！共识别 <strong>${st.series_count || 0}</strong> 个游戏系列（含 ${st.series_games || 0} 款游戏）与 <strong>${st.standalone_count || 0}</strong> 个独立游戏收藏夹。</div>
              ${Object.keys(state.overrides).length ? `<button id="sg-reset-ov" class="btn btn-sm btn-ghost">重置手动微调</button>` : ""}
            </div>`
      }

      <div class="section-heading">
        <span>同系列收藏夹（≥ 2 款游戏 · 共 ${seriesList.length} 个）</span>
        <span style="font-size:12px;color:var(--text-2);font-weight:400">可直接编辑系列名，或点击游戏标签上的 × 将其拆出为独立游戏</span>
      </div>
      <div class="series-grid">
        ${
          seriesList.length
            ? seriesList
                .map(
                  (grp, idx) => `
          <div class="series-card ${grp.needs_zh ? "needs-zh" : ""}">
            <div class="series-card-head">
              <input class="series-name-input" data-sidx="${idx}" value="${esc(grp.name)}" />
              <span class="pill pill-accent">${grp.count} 款</span>
            </div>
            <div style="font-size:11.5px;color:var(--text-2)">${esc(grp.reason)}</div>
            <div class="chip-list">
              ${grp.games
                .map(
                  (g) => `
                <span class="game-chip" title="${esc(g.original_name)}">
                  <span>${esc(g.display_name)}</span>
                  <button data-split-appid="${g.appid}" data-split-name="${esc(g.display_name)}" title="拆出为独立游戏收藏夹">×</button>
                </span>`
                )
                .join("")}
            </div>
          </div>`
                )
                .join("")
            : `<div class="empty-state" style="grid-column:1/-1">未识别出同系列游戏</div>`
        }
      </div>

      ${
        state.standaloneMode === "own_name"
          ? `
        <div class="section-heading" style="margin-top:22px">
          <span>独立游戏收藏夹（以自身中文名命名 · 共 ${soloList.length} 个）</span>
          <span style="font-size:12px;color:var(--text-2);font-weight:400">可点击“并入系列”将漏网游戏归入任意系列</span>
        </div>
        <div class="standalone-grid">
          ${soloList
            .map(
              (grp) => `
            <div class="solo-row ${grp.needs_zh ? "needs-zh" : ""}">
              <input class="series-name-input solo-name-input" data-solo-appid="${grp.appids[0]}" value="${esc(grp.name)}" />
              <button class="btn btn-sm btn-ghost btn-merge-solo" data-appid="${grp.appids[0]}" data-name="${esc(grp.name)}">并入</button>
            </div>`
            )
            .join("")}
        </div>`
          : ""
      }
    </div>
  `;

  // Event bindings
  const reloadPreview = async () => {
    await fetchSeriesPreview();
    rerender();
  };

  document.getElementById("sg-scope").onchange = (e) => {
    state.scope = e.target.value;
    reloadPreview();
  };
  document.getElementById("sg-solo").onchange = (e) => {
    state.standaloneMode = e.target.value;
    reloadPreview();
  };
  document.getElementById("sg-suffix").onchange = (e) => {
    state.seriesSuffix = e.target.value;
    reloadPreview();
  };
  document.getElementById("sg-ignore-hidden").onchange = (e) => {
    state.ignoreHidden = e.target.checked;
    reloadPreview();
  };
  document.getElementById("sg-autosort").onchange = (e) => {
    state.autoSort = e.target.checked;
    rerender();
  };
  document.getElementById("sg-prefix").onchange = (e) => {
    state.prefixStyle = e.target.value;
  };
  document.getElementById("sg-replace").onchange = (e) => {
    state.replaceAllStatic = e.target.checked;
  };
  document.getElementById("sg-search").oninput = (e) => {
    state.seriesSearch = e.target.value;
    rerender();
    const el = document.getElementById("sg-search");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  const goTr = document.getElementById("sg-go-translate");
  if (goTr) {
    goTr.onclick = async () => {
      const { task_id } = await apiPost("/api/translate/start", { use_network: true });
      runTaskModal("先抓取缺失游戏中文名", task_id, async () => {
        await appState.refresh();
        await fetchSeriesPreview();
        rerender();
      });
    };
  }

  const resetOv = document.getElementById("sg-reset-ov");
  if (resetOv) {
    resetOv.onclick = () => {
      state.overrides = {};
      reloadPreview();
    };
  }

  host.querySelectorAll(".series-name-input[data-sidx]").forEach((inp) => {
    inp.onchange = () => {
      const grp = seriesList[Number(inp.dataset.sidx)];
      const val = inp.value.trim();
      if (!val || !grp) return;
      grp.name = val;
      grp.appids.forEach((aid) => {
        state.overrides[String(aid)] = val;
      });
    };
  });

  host.querySelectorAll(".solo-name-input").forEach((inp) => {
    inp.onchange = () => {
      const aid = inp.dataset.soloAppid;
      const val = inp.value.trim();
      if (val) state.overrides[aid] = val;
    };
  });

  host.querySelectorAll("[data-split-appid]").forEach((btn) => {
    btn.onclick = () => {
      const aid = btn.dataset.splitAppid;
      const ownName = btn.dataset.splitName;
      state.overrides[aid] = ownName;
      reloadPreview();
    };
  });

  host.querySelectorAll(".btn-merge-solo").forEach((btn) => {
    btn.onclick = async () => {
      const aid = btn.dataset.appid;
      const existingNames = (prev.series || []).map((s) => s.name);
      const dlg = await showDialog({
        title: `将《${btn.dataset.name}》并入系列`,
        bodyHtml: `
          <label class="field-label">输入目标中文系列名称（或从下方已有系列中选择）</label>
          <input id="merge-target-inp" class="input" style="width:100%" placeholder="例如：生化危机" />
          ${
            existingNames.length
              ? `<div style="margin-top:8px"><label class="field-label">快捷选择已有系列</label>
                 <select id="merge-target-sel" class="select" style="width:100%">
                   <option value="">-- 选择已有系列 --</option>
                   ${existingNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("")}
                 </select></div>`
              : ""
          }
        `,
        confirmText: "确定并入",
      });
      if (!dlg) return;
      const target =
        dlg.querySelector("#merge-target-inp").value.trim() ||
        dlg.querySelector("#merge-target-sel")?.value?.trim();
      if (!target) return;
      state.overrides[aid] = target;
      reloadPreview();
    };
  });

  document.getElementById("sg-apply").onclick = async () => {
    const allGroups = [...(prev.series || []), ...(prev.standalone || [])];
    if (!allGroups.length) {
      toast("没有可写入的分组", "err");
      return;
    }
    const dlg = await showDialog({
      title: "确认写入自动分组到 Steam",
      bodyHtml: `
        <p style="margin:0;color:var(--text-1)">
          即将写入 <strong>${allGroups.length}</strong> 个收藏夹到 Steam
          （${state.replaceAllStatic ? "替换现有静态收藏夹" : "与现有收藏夹合并"}
          ${state.autoSort ? "，并联动按拼音首字母排序" : ""}）。<br><br>
          写入前会自动备份当前 Steam 收藏集文件，动态收藏集与“我的最爱/已隐藏”不受影响。
        </p>`,
      confirmText: "立即应用",
    });
    if (!dlg) return;
    try {
      const { task_id } = await apiPost("/api/series/apply", {
        groups: allGroups.map((g) => ({ name: g.name, appids: g.appids })),
        replace_all_static: state.replaceAllStatic,
        auto_sort: state.autoSort,
        sort_mode: "pinyin_asc",
        prefix_style: state.prefixStyle,
      });
      runTaskModal("写入系列与单作收藏夹", task_id, async () => {
        resetClassifyDraft();
        await appState.refresh();
        rerender();
      });
    } catch (err) {
      toast(err.message, "err");
    }
  };
}

function renderManualSubTab(host, appState, rerender) {
  ensureDraft(appState);
  const games = appState.data.games || [];
  const draftCols = state.draftCols;

  const gameToCols = new Map();
  draftCols.forEach((c) => {
    c.appids.forEach((aid) => {
      if (!gameToCols.has(aid)) gameToCols.set(aid, []);
      gameToCols.get(aid).push(c);
    });
  });

  const q = state.manualSearch.trim().toLowerCase();
  const visibleGames = games.filter((g) => {
    if (state.activeCol === "__uncat__") {
      if ((gameToCols.get(g.appid) || []).length > 0 || g.hidden) return false;
    } else if (state.activeCol !== "__all__") {
      const col = draftCols.find((c) => c.id === state.activeCol);
      if (!col || !col.appids.includes(g.appid)) return false;
    }
    if (state.manualFilter === "installed" && !g.installed) return false;
    if (state.manualFilter === "unplayed" && (g.playtime_minutes || 0) > 0) return false;
    if (state.manualFilter === "uncat" && (gameToCols.get(g.appid) || []).length > 0) return false;
    if (q) {
      const hay = `${g.effective_name} ${g.original_name} ${g.pinyin_key} ${g.appid}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const uncatCount = games.filter((g) => !(gameToCols.get(g.appid) || []).length && !g.hidden).length;

  host.innerHTML = `
    <div class="split-pane">
      <aside class="col-sidebar">
        <div class="col-sidebar-head">
          <button id="mc-new" class="btn btn-sm btn-primary">+ 新建夹</button>
          <button id="mc-zh-names" class="btn btn-sm" title="把英文收藏夹名称智能建议为中文">汉化夹名</button>
          <button id="mc-clean-empty" class="btn btn-sm btn-ghost" title="删除游戏数为 0 的空收藏夹">清空气夹</button>
          <button id="mc-merge" class="btn btn-sm btn-ghost" title="将两个收藏夹合并为一个">合并</button>
        </div>
        <div class="col-list" id="mc-col-list">
          <div class="col-item ${state.activeCol === "__all__" ? "active" : ""}" data-col="__all__">
            <span class="col-item-name">全部游戏</span>
            <span class="pill">${games.length}</span>
          </div>
          <div class="col-item ${state.activeCol === "__uncat__" ? "active" : ""}" data-col="__uncat__">
            <span class="col-item-name">未分类游戏</span>
            <span class="pill pill-amber">${uncatCount}</span>
          </div>
          <div style="height:1px;background:var(--border);margin:6px 4px"></div>
          ${draftCols
            .map(
              (c) => `
            <div class="col-item ${state.activeCol === c.id ? "active" : ""}" data-col="${esc(c.id)}" data-drop-col="${esc(c.id)}">
              <span class="col-item-name" title="${esc(c.name)}">${esc(c.name)}</span>
              <span class="pill">${c.appids.length}</span>
              <div class="col-item-actions">
                <button class="col-mini-btn" data-ren="${esc(c.id)}" title="重命名">改</button>
                <button class="col-mini-btn" data-del="${esc(c.id)}" title="删除">删</button>
              </div>
            </div>`
            )
            .join("")}
        </div>
      </aside>

      <div class="classify-main">
        <div class="toolbar">
          <input id="mc-search" class="input" style="width:210px" placeholder="搜索游戏..." value="${esc(state.manualSearch)}" />
          <select id="mc-filter" class="select">
            <option value="all" ${state.manualFilter === "all" ? "selected" : ""}>全部状态</option>
            <option value="installed" ${state.manualFilter === "installed" ? "selected" : ""}>仅已安装</option>
            <option value="unplayed" ${state.manualFilter === "unplayed" ? "selected" : ""}>从未玩过 (0h)</option>
            <option value="uncat" ${state.manualFilter === "uncat" ? "selected" : ""}>仅未分类</option>
          </select>
          <button id="mc-select-all" class="btn btn-sm btn-ghost">全选当前 (${visibleGames.length})</button>
          <button id="mc-clear-sel" class="btn btn-sm btn-ghost ${state.selectedGames.size ? "" : "hidden"}">清空选择</button>
          <div class="toolbar-spacer"></div>
          ${state.dirty ? `<button id="mc-discard" class="btn btn-sm btn-ghost">撤销草稿</button>` : ""}
          <button id="mc-save" class="btn ${state.dirty ? "btn-primary" : ""}" ${state.dirty ? "" : "disabled"}>
            ${state.dirty ? "保存变更到 Steam *" : "无待保存变更"}
          </button>
        </div>

        <div class="scroll-area" id="mc-games-host">
          ${
            visibleGames.length
              ? `<div class="games-grid">${visibleGames
                  .map((g) => {
                    const cols = gameToCols.get(g.appid) || [];
                    return `
                  <div class="game-card ${state.selectedGames.has(g.appid) ? "selected" : ""}"
                       draggable="true" data-appid="${g.appid}">
                    <div class="cover-box" style="height:88px">
                      <img src="/api/cover/${g.appid}" loading="lazy" alt=""
                           onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
                      <div class="cover-fallback" style="display:none">${esc(g.effective_name.slice(0, 2))}</div>
                      <div class="card-check">${state.selectedGames.has(g.appid) ? "✓" : ""}</div>
                    </div>
                    <div class="card-body">
                      <div class="card-title" title="${esc(g.effective_name)}">${esc(g.effective_name)}</div>
                      <div class="chip-list" style="margin-top:4px">
                        ${
                          cols.length
                            ? cols
                                .slice(0, 3)
                                .map((c) => `<span class="pill pill-accent">${esc(c.clean_name || c.name)}</span>`)
                                .join("")
                            : `<span class="pill">未分类</span>`
                        }
                        ${cols.length > 3 ? `<span class="pill">+${cols.length - 3}</span>` : ""}
                      </div>
                    </div>
                  </div>`;
                  })
                  .join("")}</div>`
              : `<div class="empty-state">此视图下暂无游戏（提示：选中游戏后可直接拖拽到左侧任意收藏夹）</div>`
          }
        </div>

        ${
          state.selectedGames.size
            ? `
          <div class="floating-bar">
            <strong>已选 ${state.selectedGames.size} 款游戏</strong>
            <span style="color:var(--text-2);font-size:12px">可直接拖到左侧收藏夹，或快速归类：</span>
            <select id="mc-target-col" class="select">
              ${draftCols.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}
            </select>
            <button id="mc-add-to" class="btn btn-sm btn-primary">加入收藏夹</button>
            <button id="mc-move-to" class="btn btn-sm btn-success">仅保留到此夹</button>
            <button id="mc-remove-from" class="btn btn-sm btn-danger">移出此夹</button>
          </div>`
            : ""
        }
      </div>
    </div>
  `;

  // Sidebar click & drag-drop targets
  host.querySelectorAll("#mc-col-list .col-item").forEach((el) => {
    el.onclick = (e) => {
      if (e.target.closest(".col-mini-btn")) return;
      state.activeCol = el.dataset.col;
      rerender();
    };
    const dropId = el.dataset.dropCol;
    if (dropId) {
      el.ondragover = (e) => {
        e.preventDefault();
        el.classList.add("drop-over");
      };
      el.ondragleave = () => el.classList.remove("drop-over");
      el.ondrop = (e) => {
        e.preventDefault();
        el.classList.remove("drop-over");
        const raw = e.dataTransfer.getData("text/plain");
        const ids = raw ? raw.split(",").map(Number).filter(Boolean) : Array.from(state.selectedGames);
        const col = draftCols.find((c) => c.id === dropId);
        if (!col || !ids.length) return;
        const set = new Set(col.appids);
        ids.forEach((id) => set.add(id));
        col.appids = Array.from(set).sort((a, b) => a - b);
        state.dirty = true;
        toast(`已将 ${ids.length} 款游戏加入「${col.name}」`);
        rerender();
      };
    }
  });

  // Rename / Delete collection
  host.querySelectorAll("[data-ren]").forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const col = draftCols.find((c) => c.id === btn.dataset.ren);
      if (!col) return;
      const dlg = await showDialog({
        title: "重命名收藏夹（建议使用中文名）",
        bodyHtml: `<input id="ren-inp" class="input" style="width:100%" value="${esc(col.name)}" />`,
        confirmText: "确定",
      });
      if (!dlg) return;
      const nn = dlg.querySelector("#ren-inp").value.trim();
      if (!nn || nn === col.name) return;
      col.name = nn;
      col.clean_name = nn;
      state.dirty = true;
      rerender();
    };
  });

  host.querySelectorAll("[data-del]").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.del;
      state.draftCols = draftCols.filter((c) => c.id !== id);
      if (!id.startsWith("__new_")) state.deletedIds.add(id);
      if (state.activeCol === id) state.activeCol = "__all__";
      state.dirty = true;
      rerender();
    };
  });

  // New collection
  document.getElementById("mc-new").onclick = async () => {
    const dlg = await showDialog({
      title: "新建中文收藏夹",
      bodyHtml: `<input id="new-col-inp" class="input" style="width:100%" placeholder="例如：动作冒险、生化危机、魂系精选..." />`,
      confirmText: "创建",
    });
    if (!dlg) return;
    const name = dlg.querySelector("#new-col-inp").value.trim();
    if (!name) return;
    if (draftCols.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
      toast("已存在同名收藏夹", "err");
      return;
    }
    const cid = `__new_${Date.now()}`;
    draftCols.unshift({ id: cid, name, clean_name: name, appids: [] });
    state.activeCol = cid;
    state.dirty = true;
    rerender();
  };

  // Clean empty collections
  document.getElementById("mc-clean-empty").onclick = () => {
    const empties = draftCols.filter((c) => c.appids.length === 0);
    if (!empties.length) {
      toast("没有空的收藏夹");
      return;
    }
    empties.forEach((c) => {
      if (!c.id.startsWith("__new_")) state.deletedIds.add(c.id);
    });
    state.draftCols = draftCols.filter((c) => c.appids.length > 0);
    state.activeCol = "__all__";
    state.dirty = true;
    toast(`已清理 ${empties.length} 个空收藏夹（记得点保存）`);
    rerender();
  };

  // Merge two collections
  document.getElementById("mc-merge").onclick = async () => {
    if (draftCols.length < 2) {
      toast("至少需要 2 个收藏夹才能合并", "err");
      return;
    }
    const opts = draftCols.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${c.appids.length})</option>`).join("");
    const dlg = await showDialog({
      title: "合并收藏夹",
      bodyHtml: `
        <div style="display:flex;flex-direction:column;gap:10px">
          <div><label class="field-label">将此收藏夹（合并后删除）</label><select id="mg-src" class="select" style="width:100%">${opts}</select></div>
          <div><label class="field-label">合并进此目标收藏夹</label><select id="mg-dst" class="select" style="width:100%">${opts}</select></div>
        </div>
      `,
      confirmText: "执行合并",
    });
    if (!dlg) return;
    const srcId = dlg.querySelector("#mg-src").value;
    const dstId = dlg.querySelector("#mg-dst").value;
    if (!srcId || !dstId || srcId === dstId) {
      toast("请选择两个不同的收藏夹", "err");
      return;
    }
    const src = draftCols.find((c) => c.id === srcId);
    const dst = draftCols.find((c) => c.id === dstId);
    if (!src || !dst) return;
    dst.appids = Array.from(new Set([...dst.appids, ...src.appids])).sort((a, b) => a - b);
    state.draftCols = draftCols.filter((c) => c.id !== srcId);
    if (!srcId.startsWith("__new_")) state.deletedIds.add(srcId);
    state.activeCol = dstId;
    state.dirty = true;
    toast(`已将「${src.name}」合并到「${dst.name}」`);
    rerender();
  };

  // Translate English collection names to Chinese
  document.getElementById("mc-zh-names").onclick = async () => {
    try {
      const { suggestions } = await apiPost("/api/collections/translate-names", {});
      if (!suggestions?.length) {
        toast("未发现可自动汉化的英文收藏夹名称");
        return;
      }
      let changed = 0;
      suggestions.forEach((s) => {
        const col = draftCols.find((c) => c.id === s.id);
        if (col) {
          col.name = s.suggested_zh;
          col.clean_name = s.suggested_zh;
          changed++;
        }
      });
      if (changed) {
        state.dirty = true;
        toast(`已将 ${changed} 个英文收藏夹改为中文名（记得点保存）`);
        rerender();
      }
    } catch (err) {
      toast(err.message, "err");
    }
  };

  // Game card selection & drag
  host.querySelectorAll("#mc-games-host .game-card").forEach((card) => {
    const appid = Number(card.dataset.appid);
    card.onclick = () => {
      if (state.selectedGames.has(appid)) state.selectedGames.delete(appid);
      else state.selectedGames.add(appid);
      rerender();
    };
    card.ondragstart = (e) => {
      const dragIds = state.selectedGames.has(appid) ? Array.from(state.selectedGames) : [appid];
      e.dataTransfer.setData("text/plain", dragIds.join(","));
    };
  });

  document.getElementById("mc-search").oninput = (e) => {
    state.manualSearch = e.target.value;
    rerender();
    const el = document.getElementById("mc-search");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };
  document.getElementById("mc-filter").onchange = (e) => {
    state.manualFilter = e.target.value;
    rerender();
  };
  document.getElementById("mc-select-all").onclick = () => {
    visibleGames.forEach((g) => state.selectedGames.add(g.appid));
    rerender();
  };
  const clrBtn = document.getElementById("mc-clear-sel");
  if (clrBtn) {
    clrBtn.onclick = () => {
      state.selectedGames.clear();
      rerender();
    };
  }

  // Floating bar actions
  const addBtn = document.getElementById("mc-add-to");
  if (addBtn) {
    addBtn.onclick = () => {
      const tid = document.getElementById("mc-target-col").value;
      const col = draftCols.find((c) => c.id === tid);
      if (!col) return;
      col.appids = Array.from(new Set([...col.appids, ...state.selectedGames])).sort((a, b) => a - b);
      state.dirty = true;
      toast(`已加入「${col.name}」`);
      rerender();
    };
  }
  const moveBtn = document.getElementById("mc-move-to");
  if (moveBtn) {
    moveBtn.onclick = () => {
      const tid = document.getElementById("mc-target-col").value;
      const ids = state.selectedGames;
      draftCols.forEach((c) => {
        if (c.id === tid) {
          c.appids = Array.from(new Set([...c.appids, ...ids])).sort((a, b) => a - b);
        } else {
          c.appids = c.appids.filter((x) => !ids.has(x));
        }
      });
      state.dirty = true;
      toast("已移动到目标收藏夹");
      rerender();
    };
  }
  const remBtn = document.getElementById("mc-remove-from");
  if (remBtn) {
    remBtn.onclick = () => {
      const tid = document.getElementById("mc-target-col").value;
      const col = draftCols.find((c) => c.id === tid);
      if (!col) return;
      col.appids = col.appids.filter((x) => !state.selectedGames.has(x));
      state.dirty = true;
      toast(`已从「${col.name}」移出`);
      rerender();
    };
  }

  const discBtn = document.getElementById("mc-discard");
  if (discBtn) {
    discBtn.onclick = () => {
      resetClassifyDraft();
      rerender();
    };
  }

  document.getElementById("mc-save").onclick = async () => {
    const dlg = await showDialog({
      title: "确认保存收藏夹变更到 Steam",
      bodyHtml: `<p style="margin:0;color:var(--text-1)">将一次性备份并同步你的收藏夹修改到 Steam（删除 ${state.deletedIds.size} 个，保留/更新 ${draftCols.length} 个）。</p>`,
      confirmText: "立即保存",
    });
    if (!dlg) return;
    try {
      const payload = draftCols.map((c) => ({
        id: c.id.startsWith("__new_") ? "" : c.id,
        name: c.name,
        clean_name: c.clean_name,
        appids: c.appids,
      }));
      const { task_id } = await apiPost("/api/collections/apply", {
        collections: payload,
        delete_ids: Array.from(state.deletedIds),
      });
      runTaskModal("同步收藏夹变更到 Steam", task_id, async () => {
        resetClassifyDraft();
        state.selectedGames.clear();
        await appState.refresh();
        rerender();
      });
    } catch (err) {
      toast(err.message, "err");
    }
  };
}

export function renderClassifyView(container, appState) {
  container.innerHTML = `
    <div class="toolbar" style="padding-top:9px;padding-bottom:9px">
      <div class="segmented" id="classify-subtabs">
        <button data-sub="series" class="${state.subTab === "series" ? "active" : ""}">自动按系列 + 单作中文建夹</button>
        <button data-sub="manual" class="${state.subTab === "manual" ? "active" : ""}">极速手动分类工作台</button>
      </div>
      <span style="font-size:12px;color:var(--text-2)">
        ${
          state.subTab === "series"
            ? "同系列游戏自动归入同一个中文收藏夹，单独游戏自动归入以自身中文名命名的收藏夹"
            : "支持多选游戏直接拖拽到左侧收藏夹、合并收藏夹与一键汉化英文夹名"
        }
      </span>
    </div>
    <div id="classify-host" style="flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden"></div>
  `;

  document.querySelectorAll("#classify-subtabs button").forEach((btn) => {
    btn.onclick = () => {
      state.subTab = btn.dataset.sub;
      renderClassifyView(container, appState);
    };
  });

  const host = document.getElementById("classify-host");
  const rerender = () => renderClassifyView(container, appState);
  if (state.subTab === "series") {
    renderSeriesSubTab(host, appState, rerender);
  } else {
    renderManualSubTab(host, appState, rerender);
  }
}
