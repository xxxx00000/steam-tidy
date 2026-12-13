import { apiPost, esc, openDrawer, runTaskModal, showDialog, toast } from "./api.js";

const state = {
  mode: "pinyin_asc",
  prefixStyle: "letter_numeric",
  englishFirst: false,
  pinnedIds: new Set(),
  customOrder: [],
  cleanOverrides: {},
  deletedIds: new Set(),
  deletedNames: {}, // {id: name} for undo banner
  appidsOverrides: {}, // {id: [appid, ...]}
  newCollections: [], // [{id, name, clean_name, appids}]
  previewItems: null,
  initialized: false,
  dragId: null,
};

function initFromMeta(appState) {
  if (state.initialized) return;
  const meta = appState.data.meta || {};
  state.mode = meta.sort_mode || "pinyin_asc";
  state.prefixStyle = meta.prefix_style || "letter_numeric";
  state.pinnedIds = new Set(meta.pinned_ids || []);
  state.customOrder = Array.isArray(meta.custom_order) ? [...meta.custom_order] : [];
  state.initialized = true;
}

export function resetSortPreview() {
  state.previewItems = null;
  state.deletedIds = new Set();
  state.deletedNames = {};
  state.appidsOverrides = {};
  state.newCollections = [];
  state.cleanOverrides = {};
}

function hasDraftEdits() {
  return (
    state.deletedIds.size > 0 ||
    Object.keys(state.appidsOverrides).length > 0 ||
    state.newCollections.length > 0 ||
    Object.keys(state.cleanOverrides).length > 0
  );
}

async function fetchSortPreview() {
  const res = await apiPost("/api/sort/preview", {
    mode: state.mode,
    prefix_style: state.prefixStyle,
    pinned_ids: Array.from(state.pinnedIds),
    custom_order: state.customOrder,
    english_first: state.englishFirst,
    clean_overrides: state.cleanOverrides,
    delete_ids: Array.from(state.deletedIds),
    appids_overrides: state.appidsOverrides,
    new_collections: state.newCollections,
  });
  state.previewItems = res.items || [];
}

function openCollectionGamesDrawer(item, appState, onUpdated) {
  const allGames = appState.data.games || [];
  const gamesById = new Map(allGames.map((g) => [g.appid, g]));
  let searchQuery = "";

  const getCurrentAppids = () => {
    if (state.appidsOverrides[item.id]) {
      return [...state.appidsOverrides[item.id]];
    }
    const nc = state.newCollections.find((x) => x.id === item.id);
    if (nc) return [...nc.appids];
    return [...(item.appids || [])];
  };

  const setCurrentAppids = (nextIds) => {
    const cleanIds = Array.from(new Set(nextIds)).sort((a, b) => a - b);
    state.appidsOverrides[item.id] = cleanIds;
    const nc = state.newCollections.find((x) => x.id === item.id);
    if (nc) nc.appids = cleanIds;
    item.appids = cleanIds;
    item.count = cleanIds.length;
    item.games_changed = true;
  };

  const renderDrawer = () => {
    const curIds = getCurrentAppids();
    const curSet = new Set(curIds);
    const curGames = curIds
      .map((aid) => gamesById.get(aid) || { appid: aid, effective_name: `App ${aid}`, original_name: "" })
      .sort((a, b) => a.effective_name.localeCompare(b.effective_name, "zh-CN"));

    const q = searchQuery.trim().toLowerCase();
    const candidates = allGames
      .filter((g) => {
        if (curSet.has(g.appid)) return false;
        if (!q) return true;
        const hay = `${g.effective_name} ${g.original_name} ${g.pinyin_key} ${g.appid}`.toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 30);

    openDrawer(
      `管理「${item.clean_name || item.new_name}」中的游戏`,
      `当前共 ${curIds.length} 款游戏（修改暂存草稿，点击「应用变更到 Steam」后统一写入）`,
      `
        <div>
          <label class="field-label">当前收藏夹内的游戏（点击「移出」移除）</label>
          <div id="sort-drawer-cur" style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow-y:auto">
            ${
              curGames.length
                ? curGames
                    .map(
                      (g) => `
                <div class="cand-item" style="cursor:default;padding:7px 10px">
                  <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1">
                    <img class="row-thumb" src="/api/cover/${g.appid}" onerror="this.style.visibility='hidden'" />
                    <div style="min-width:0;flex:1">
                      <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.effective_name)}</div>
                      <div style="font-size:11px;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.original_name || `#${g.appid}`)}</div>
                    </div>
                  </div>
                  <button class="btn btn-sm btn-danger" data-rem-aid="${g.appid}">移出</button>
                </div>`
                    )
                    .join("")
                : `<div style="color:var(--text-2);font-size:12.5px;padding:8px 0">此收藏夹暂无游戏，可从下方搜索添加。</div>`
            }
          </div>
        </div>

        <div style="border-top:1px solid var(--border);padding-top:12px">
          <label class="field-label">添加库内游戏到此收藏夹</label>
          <input id="sort-drawer-search" class="input" style="width:100%;margin-bottom:8px" placeholder="输入中文名 / 英文名 / 拼音 / AppID 搜索..." value="${esc(searchQuery)}" />
          <div id="sort-drawer-add" style="display:flex;flex-direction:column;gap:6px;max-height:280px;overflow-y:auto">
            ${
              candidates.length
                ? candidates
                    .map(
                      (g) => `
                <div class="cand-item" style="cursor:default;padding:7px 10px">
                  <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1">
                    <img class="row-thumb" src="/api/cover/${g.appid}" onerror="this.style.visibility='hidden'" />
                    <div style="min-width:0;flex:1">
                      <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.effective_name)}</div>
                      <div style="font-size:11px;color:var(--text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(g.original_name || `#${g.appid}`)}</div>
                    </div>
                  </div>
                  <button class="btn btn-sm btn-primary" data-add-aid="${g.appid}">+ 添加</button>
                </div>`
                    )
                    .join("")
                : `<div style="color:var(--text-2);font-size:12.5px">没有匹配的未加入游戏</div>`
            }
          </div>
        </div>
      `
    );

    const searchEl = document.getElementById("sort-drawer-search");
    if (searchEl) {
      searchEl.oninput = (e) => {
        searchQuery = e.target.value;
        renderDrawer();
        const freshEl = document.getElementById("sort-drawer-search");
        if (freshEl) {
          freshEl.focus();
          freshEl.setSelectionRange(freshEl.value.length, freshEl.value.length);
        }
      };
    }

    document.querySelectorAll("[data-rem-aid]").forEach((btn) => {
      btn.onclick = async () => {
        const aid = Number(btn.dataset.remAid);
        setCurrentAppids(getCurrentAppids().filter((x) => x !== aid));
        renderDrawer();
        await onUpdated();
      };
    });

    document.querySelectorAll("[data-add-aid]").forEach((btn) => {
      btn.onclick = async () => {
        const aid = Number(btn.dataset.addAid);
        setCurrentAppids([...getCurrentAppids(), aid]);
        renderDrawer();
        await onUpdated();
      };
    });
  };

  renderDrawer();
}

export function renderSortView(container, appState) {
  initFromMeta(appState);

  if (!state.previewItems) {
    container.innerHTML = `<div class="empty-state">正在计算收藏夹排序预览...</div>`;
    fetchSortPreview()
      .then(() => renderSortView(container, appState))
      .catch((err) => {
        container.innerHTML = `<div class="empty-state">加载失败：${esc(err.message)}</div>`;
      });
    return;
  }

  const items = state.previewItems;
  const pendingCount =
    items.filter((x) => x.changed || x.games_changed || x.is_new).length + state.deletedIds.size;

  container.innerHTML = `
    <div class="toolbar">
      <button id="sort-az" class="btn ${state.mode === "pinyin_asc" ? "btn-primary" : ""}">一键首字母 A→Z</button>
      <button id="sort-za" class="btn ${state.mode === "pinyin_desc" ? "btn-primary" : ""}">首字母 Z→A</button>
      <button id="sort-cnt-desc" class="btn ${state.mode === "count_desc" ? "btn-primary" : ""}">游戏数 多→少</button>
      <button id="sort-cnt-asc" class="btn ${state.mode === "count_asc" ? "btn-primary" : ""}">游戏数 少→多</button>
      <select id="sort-prefix" class="select">
        <option value="letter_numeric" ${state.prefixStyle === "letter_numeric" ? "selected" : ""}>首字母+序号（A01. 推荐，严格拼音序）</option>
        <option value="numeric" ${state.prefixStyle === "numeric" ? "selected" : ""}>纯数字序号（01. 02.）</option>
        <option value="letter" ${state.prefixStyle === "letter" ? "selected" : ""}>简洁首字母（A - 名称）</option>
        <option value="none" ${state.prefixStyle === "none" ? "selected" : ""}>还原纯原名（剥离全部前缀）</option>
      </select>
      <button id="sort-new-col" class="btn btn-success">+ 新建收藏夹</button>
      <button id="sort-zh-cols" class="btn btn-ghost">一键汉化英文夹名</button>
      <div class="toolbar-spacer"></div>
      ${hasDraftEdits() ? `<button id="sort-discard" class="btn btn-ghost">撤销修改</button>` : ""}
      <button id="sort-apply" class="btn btn-primary" ${items.length || state.deletedIds.size ? "" : "disabled"}>
        应用变更到 Steam (${pendingCount} 项)
      </button>
    </div>

    <div class="scroll-area">
      <div class="banner banner-info" style="max-width:1080px">
        <div>
          拖动左侧 <code>⋮⋮</code> 调整顺序，点击 <code>★</code> 置顶；可直接修改名称、点击 <strong>管理游戏</strong> 增删该收藏夹里的游戏，或点击 <strong>删除</strong> 移除收藏夹。所有改动点击右上角「应用变更到 Steam」后统一写入并自动备份。
        </div>
      </div>

      ${
        state.deletedIds.size
          ? `<div class="banner banner-warn" style="max-width:1080px;flex-wrap:wrap">
              <div>
                <strong>待删除 ${state.deletedIds.size} 个收藏夹</strong>（应用后才会从 Steam 删除）：
                <span class="chip-list" style="display:inline-flex;margin-left:8px">
                  ${Array.from(state.deletedIds)
                    .map(
                      (id) => `<span class="game-chip">
                        <span>${esc(state.deletedNames[id] || id)}</span>
                        <button data-restore-del="${esc(id)}" title="撤销删除">恢复</button>
                      </span>`
                    )
                    .join("")}
                </span>
              </div>
            </div>`
          : ""
      }

      ${
        items.length
          ? `
        <div class="sort-list" id="sort-list">
          ${items
            .map((it) => {
              let badge = `<span class="pill">不变</span>`;
              if (it.is_new) badge = `<span class="pill pill-green">新建</span>`;
              else if (it.changed || it.games_changed) badge = `<span class="pill pill-accent">将更新</span>`;
              return `
            <div class="sort-row" draggable="true" data-id="${esc(it.id)}">
              <div class="sort-handle" title="拖动调整顺序">⋮⋮</div>
              <button class="pin-btn ${it.pinned ? "pinned" : ""}" data-pin="${esc(it.id)}" title="${it.pinned ? "取消置顶" : "置顶到顶部 # 区"}">★</button>
              <input class="series-name-input sort-clean-inp" data-clean-id="${esc(it.id)}" value="${esc(it.clean_name)}" title="点击可直接修改收藏夹中文原名" />
              <div class="sort-arrow">→</div>
              <div class="sort-new" title="写入 Steam 后的显示名">${esc(it.new_name)}</div>
              <button class="btn btn-sm ${it.games_changed ? "btn-success" : "btn-ghost"}" data-edit-games="${esc(it.id)}">管理游戏 (${it.count})</button>
              <div>${badge}</div>
              <button class="btn btn-sm btn-danger" data-del-col="${esc(it.id)}" data-del-name="${esc(it.clean_name)}">删除</button>
            </div>`;
            })
            .join("")}
        </div>`
          : `<div class="empty-state">当前没有可显示的静态收藏夹，可点击「+ 新建收藏夹」或在「分类与系列」中生成。</div>`
      }
    </div>
  `;

  const updateAndRefresh = async () => {
    await fetchSortPreview();
    renderSortView(container, appState);
  };

  document.getElementById("sort-az").onclick = () => {
    state.mode = "pinyin_asc";
    updateAndRefresh();
  };
  document.getElementById("sort-za").onclick = () => {
    state.mode = "pinyin_desc";
    updateAndRefresh();
  };
  document.getElementById("sort-cnt-desc").onclick = () => {
    state.mode = "count_desc";
    updateAndRefresh();
  };
  document.getElementById("sort-cnt-asc").onclick = () => {
    state.mode = "count_asc";
    updateAndRefresh();
  };
  document.getElementById("sort-prefix").onchange = (e) => {
    state.prefixStyle = e.target.value;
    updateAndRefresh();
  };

  document.getElementById("sort-new-col").onclick = async () => {
    const dlg = await showDialog({
      title: "新建中文收藏夹",
      bodyHtml: `<input id="sort-new-inp" class="input" style="width:100%" placeholder="输入收藏夹名称，例如：正在游玩、生化危机..." />`,
      confirmText: "创建",
    });
    if (!dlg) return;
    const name = dlg.querySelector("#sort-new-inp").value.trim();
    if (!name) return;
    if (items.some((c) => c.clean_name.toLowerCase() === name.toLowerCase())) {
      toast("已存在同名收藏夹", "err");
      return;
    }
    const nid = `__new_${Date.now()}`;
    state.newCollections.push({ id: nid, name, clean_name: name, appids: [] });
    await updateAndRefresh();
    const createdItem = (state.previewItems || []).find((x) => x.id === nid);
    if (createdItem) {
      openCollectionGamesDrawer(createdItem, appState, updateAndRefresh);
    }
  };

  const discardBtn = document.getElementById("sort-discard");
  if (discardBtn) {
    discardBtn.onclick = () => {
      resetSortPreview();
      renderSortView(container, appState);
      toast("已撤销未保存的编辑与删除操作");
    };
  }

  document.getElementById("sort-zh-cols").onclick = async () => {
    try {
      const { suggestions } = await apiPost("/api/collections/translate-names", {});
      if (!suggestions?.length) {
        toast("所有收藏夹已是中文，或暂无自动匹配项");
        return;
      }
      suggestions.forEach((s) => {
        state.cleanOverrides[s.id] = s.suggested_zh;
      });
      toast(`已自动替换 ${suggestions.length} 个英文收藏夹为中文名`);
      updateAndRefresh();
    } catch (err) {
      toast(err.message, "err");
    }
  };

  container.querySelectorAll("[data-pin]").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.pin;
      if (state.pinnedIds.has(id)) state.pinnedIds.delete(id);
      else state.pinnedIds.add(id);
      updateAndRefresh();
    };
  });

  container.querySelectorAll(".sort-clean-inp").forEach((inp) => {
    inp.onchange = () => {
      const id = inp.dataset.cleanId;
      const val = inp.value.trim();
      if (!val) return;
      state.cleanOverrides[id] = val;
      updateAndRefresh();
    };
  });

  container.querySelectorAll("[data-edit-games]").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.editGames;
      const item = items.find((x) => x.id === id);
      if (item) {
        openCollectionGamesDrawer(item, appState, updateAndRefresh);
      }
    };
  });

  container.querySelectorAll("[data-del-col]").forEach((btn) => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const id = btn.dataset.delCol;
      const name = btn.dataset.delName || id;
      if (id.startsWith("__new_")) {
        state.newCollections = state.newCollections.filter((x) => x.id !== id);
        delete state.appidsOverrides[id];
      } else {
        state.deletedIds.add(id);
        state.deletedNames[id] = name;
      }
      state.pinnedIds.delete(id);
      updateAndRefresh();
    };
  });

  container.querySelectorAll("[data-restore-del]").forEach((btn) => {
    btn.onclick = () => {
      const id = btn.dataset.restoreDel;
      state.deletedIds.delete(id);
      delete state.deletedNames[id];
      updateAndRefresh();
    };
  });

  // Drag & drop custom ordering
  container.querySelectorAll(".sort-row").forEach((row) => {
    const id = row.dataset.id;
    row.ondragstart = (e) => {
      if (e.target.closest("input, button")) {
        e.preventDefault();
        return;
      }
      state.dragId = id;
      row.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
    };
    row.ondragend = () => {
      row.classList.remove("dragging");
      container.querySelectorAll(".sort-row").forEach((r) => r.classList.remove("drag-target"));
    };
    row.ondragover = (e) => {
      e.preventDefault();
      if (state.dragId && state.dragId !== id) row.classList.add("drag-target");
    };
    row.ondragleave = () => row.classList.remove("drag-target");
    row.ondrop = (e) => {
      e.preventDefault();
      row.classList.remove("drag-target");
      if (!state.dragId || state.dragId === id) return;
      const order = items.map((x) => x.id);
      const fromIdx = order.indexOf(state.dragId);
      const toIdx = order.indexOf(id);
      if (fromIdx < 0 || toIdx < 0) return;
      order.splice(fromIdx, 1);
      order.splice(toIdx, 0, state.dragId);
      state.customOrder = order;
      state.mode = "custom";
      if (state.prefixStyle === "letter" || state.prefixStyle === "letter_numeric") {
        state.prefixStyle = "numeric";
        toast("已切换为自定义拖拽顺序（自动采用数字序号前缀确保 Steam 严格按拖拽序显示）");
      }
      updateAndRefresh();
    };
  });

  document.getElementById("sort-apply").onclick = async () => {
    const dlg = await showDialog({
      title: "确认应用收藏夹变更到 Steam",
      bodyHtml: `
        <p style="margin:0;color:var(--text-1)">
          即将同步 <strong>${pendingCount}</strong> 项变更到 Steam
          （含重命名/排序、游戏增删${state.newCollections.length ? `、新建 ${state.newCollections.length} 个` : ""}${state.deletedIds.size ? `、删除 ${state.deletedIds.size} 个` : ""}）。<br><br>
          写入前会自动备份当前 Steam 收藏集文件，随时可一键还原。
        </p>`,
      confirmText: "立即应用",
    });
    if (!dlg) return;
    try {
      const { task_id } = await apiPost("/api/sort/apply", {
        mode: state.mode,
        prefix_style: state.prefixStyle,
        pinned_ids: Array.from(state.pinnedIds),
        custom_order: items.map((x) => x.id),
        english_first: state.englishFirst,
        clean_overrides: state.cleanOverrides,
        delete_ids: Array.from(state.deletedIds),
        appids_overrides: state.appidsOverrides,
        new_collections: state.newCollections,
      });
      runTaskModal("应用收藏夹变更到 Steam", task_id, async () => {
        resetSortPreview();
        await appState.refresh();
        renderSortView(container, appState);
      });
    } catch (err) {
      toast(err.message, "err");
    }
  };
}
