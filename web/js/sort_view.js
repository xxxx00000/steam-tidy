import { apiPost, esc, runTaskModal, showDialog, toast } from "./api.js";

const state = {
  mode: "pinyin_asc",
  prefixStyle: "letter_numeric",
  englishFirst: false,
  pinnedIds: new Set(),
  customOrder: [],
  cleanOverrides: {},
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
}

async function fetchSortPreview() {
  const res = await apiPost("/api/sort/preview", {
    mode: state.mode,
    prefix_style: state.prefixStyle,
    pinned_ids: Array.from(state.pinnedIds),
    custom_order: state.customOrder,
    english_first: state.englishFirst,
    clean_overrides: state.cleanOverrides,
  });
  state.previewItems = res.items || [];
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
  const changedCount = items.filter((x) => x.changed).length;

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
      <button id="sort-zh-cols" class="btn btn-ghost">一键汉化英文夹名</button>
      <div class="toolbar-spacer"></div>
      <button id="sort-apply" class="btn btn-primary" ${items.length ? "" : "disabled"}>
        应用排序到 Steam (${changedCount} 项变更)
      </button>
    </div>

    <div class="scroll-area">
      <div class="banner banner-info" style="max-width:980px">
        <div>
          Steam 侧边栏按名称字符编码排序，中文默认不按拼音排。本工具自动生成规整前缀使 Steam 严格呈现你的顺序，并永久记住干净原名，<strong>随时可一键还原纯原名</strong>。
          拖动左侧 <code>⋮⋮</code> 可任意调整顺序，点击 <code>★</code> 可置顶。
        </div>
      </div>

      ${
        items.length
          ? `
        <div class="sort-list" id="sort-list">
          ${items
            .map(
              (it) => `
            <div class="sort-row" draggable="true" data-id="${esc(it.id)}">
              <div class="sort-handle" title="拖动调整顺序">⋮⋮</div>
              <button class="pin-btn ${it.pinned ? "pinned" : ""}" data-pin="${esc(it.id)}" title="${it.pinned ? "取消置顶" : "置顶到顶部 # 区"}">★</button>
              <input class="series-name-input sort-clean-inp" data-clean-id="${esc(it.id)}" value="${esc(it.clean_name)}" title="点击可直接修改收藏夹中文原名" />
              <div class="sort-arrow">→</div>
              <div class="sort-new" title="写入 Steam 后的显示名">${esc(it.new_name)}</div>
              <div style="color:var(--text-2);font-size:12px">${it.count} 款游戏</div>
              <div>${it.changed ? `<span class="pill pill-accent">将更新</span>` : `<span class="pill">不变</span>`}</div>
            </div>`
            )
            .join("")}
        </div>`
          : `<div class="empty-state">Steam 中暂无自定义静态收藏夹，可先在「分类与系列」中一键生成中文收藏夹。</div>`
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

  // Drag & drop custom ordering
  container.querySelectorAll(".sort-row").forEach((row) => {
    const id = row.dataset.id;
    row.ondragstart = (e) => {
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
      // If using custom drag order with letter-only prefix, auto-switch to numeric so Steam respects drag order.
      if (state.prefixStyle === "letter" || state.prefixStyle === "letter_numeric") {
        state.prefixStyle = "numeric";
        toast("已切换为自定义拖拽顺序（自动采用数字序号前缀确保 Steam 严格按拖拽序显示）");
      }
      updateAndRefresh();
    };
  });

  document.getElementById("sort-apply").onclick = async () => {
    const dlg = await showDialog({
      title: "确认应用收藏夹排序到 Steam",
      bodyHtml: `
        <p style="margin:0;color:var(--text-1)">
          将更新 <strong>${changedCount}</strong> 个收藏夹的名称（写入前会自动备份，随时可一键还原纯原名）。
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
      });
      runTaskModal("应用收藏夹排序到 Steam", task_id, async () => {
        state.cleanOverrides = {};
        state.previewItems = null;
        await appState.refresh();
        renderSortView(container, appState);
      });
    } catch (err) {
      toast(err.message, "err");
    }
  };
}
