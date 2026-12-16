import { apiGet, apiPost, esc, runTaskModal, showDialog, skeletonCards, toast } from "./api.js";
import { icon } from "./icons.js";

const state = {
  subTab: "series", // series | genre | studio | playstate | manual
  // Shared scheme apply options
  scope: "all",
  ignoreHidden: true,
  autoSort: true,
  prefixStyle: "letter_numeric",
  replaceAllStatic: false,
  // Series auto-grouper state
  standaloneMode: "own_name",
  singleSeriesToSeries: true,
  seriesExclusive: true,
  seriesSuffix: "",
  overrides: {}, // {appidStr: forcedName}
  preview: null,
  seriesSearch: "",
  // Genre scheme state
  genreSource: "both", // both | genres | tags
  genreSelected: [],
  genreExclusivePrimary: false,
  genreExclusiveApply: false,
  genreSearch: "",
  genrePreview: null,
  // Studio scheme state
  studioRole: "publisher", // publisher | developer | both
  studioMinCount: 2,
  studioSelected: [],
  studioExclusiveApply: true,
  studioSearch: "",
  studioPreview: null,
  // Playstate scheme state
  playstateSelected: [],
  playstateExclusiveApply: false,
  playstatePreview: null,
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
  state.genrePreview = null;
  state.studioPreview = null;
  state.playstatePreview = null;
}

async function fetchSeriesPreview() {
  state.preview = await apiPost("/api/schemes/preview", {
    scheme: "series",
    scope: state.scope,
    ignore_hidden: state.ignoreHidden,
    standalone_mode: state.standaloneMode,
    single_series_to_series: state.singleSeriesToSeries,
    series_suffix: state.seriesSuffix,
    overrides: state.overrides,
  });
}

async function fetchGenrePreview() {
  state.genrePreview = await apiPost("/api/schemes/preview", {
    scheme: "genre",
    scope: state.scope,
    ignore_hidden: state.ignoreHidden,
    source: state.genreSource,
    selected_types: state.genreSelected,
    exclusive_primary: state.genreExclusivePrimary,
    min_count: 1,
  });
}

async function fetchStudioPreview() {
  state.studioPreview = await apiPost("/api/schemes/preview", {
    scheme: "studio",
    scope: state.scope,
    ignore_hidden: state.ignoreHidden,
    role: state.studioRole,
    min_count: state.studioMinCount,
    selected_studios: state.studioSelected,
    exclusive_primary: state.studioExclusiveApply,
  });
}

async function fetchPlaystatePreview() {
  state.playstatePreview = await apiPost("/api/schemes/preview", {
    scheme: "playstate",
    scope: state.scope,
    ignore_hidden: state.ignoreHidden,
    selected_buckets: state.playstateSelected,
    exclusive_primary: state.playstateExclusiveApply,
  });
}

async function openDeduplicateDialog(appState, rerender) {
  let res;
  try {
    res = await apiGet("/api/collections/duplicates");
  } catch (err) {
    toast(err.message, "err");
    return;
  }
  const dups = res.duplicates || [];
  if (!dups.length) {
    toast("未检测到跨收藏夹重复的游戏");
    return;
  }

  const dlg = await showDialog({
    title: `发现 ${dups.length} 款游戏同时在多个收藏夹中`,
    bodyHtml: `
      <p style="margin-bottom:10px">
        请为每款重复游戏选择要<strong>保留</strong>的收藏夹（已自动优选更合理的系列夹），其余收藏夹中的重复项将被移出，变空的收藏夹会自动删除。
      </p>
      <div class="dup-list">
        ${dups
          .map(
            (d) => `
          <div class="dup-row">
            <div class="flex-1 truncate">
              <div class="cand-main truncate">${esc(d.display_name)}</div>
              <div class="cand-meta">当前位于 ${d.collections.length} 个收藏夹</div>
            </div>
            <select class="select dup-keep-sel" data-appid="${d.appid}" style="max-width:210px">
              ${d.collections
                .map(
                  (c) =>
                    `<option value="${esc(c.id)}" ${c.id === d.recommended_id ? "selected" : ""}>保留：${esc(c.clean_name)} (${c.count})</option>`
                )
                .join("")}
            </select>
          </div>`
          )
          .join("")}
      </div>
    `,
    confirmText: "执行去重并清理空夹",
  });
  if (!dlg) return;

  const keepMap = {};
  dlg.querySelectorAll(".dup-keep-sel").forEach((sel) => {
    keepMap[sel.dataset.appid] = sel.value;
  });

  try {
    const { task_id } = await apiPost("/api/collections/deduplicate", {
      keep_map: keepMap,
      delete_empty: true,
    });
    runTaskModal("去重并清理空收藏夹", task_id, async () => {
      resetClassifyDraft();
      await appState.refresh();
      rerender();
    });
  } catch (err) {
    toast(err.message, "err");
  }
}

function renderSeriesSubTab(host, appState, rerender) {
  const prev = state.preview;
  if (!prev) {
    host.innerHTML = skeletonCards(6);
    fetchSeriesPreview()
      .then(rerender)
      .catch((err) => {
        host.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">${icon("alertCircle", 20)}</div>
            <h3 class="empty-state-title">分析游戏系列失败</h3>
            <p class="empty-state-desc">${esc(err.message)}</p>
          </div>`;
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
        <option value="own_name" ${state.standaloneMode === "own_name" ? "selected" : ""}>独立游戏 → 以自身中文名建夹</option>
        <option value="skip" ${state.standaloneMode === "skip" ? "selected" : ""}>仅生成系列收藏夹（跳过独立游戏）</option>
      </select>
      <select id="sg-suffix" class="select">
        <option value="" ${state.seriesSuffix === "" ? "selected" : ""}>系列名不加后缀（如：控制）</option>
        <option value="系列" ${state.seriesSuffix === "系列" ? "selected" : ""}>系列名加后缀（如：控制系列）</option>
      </select>
      <label class="checkbox-label" title="即使库里只有 1 款该系列游戏，只要它属于某个游戏系列，也归入系列收藏夹">
        <input type="checkbox" id="sg-single-series" ${state.singleSeriesToSeries ? "checked" : ""} /> 单作系列也进系列夹
      </label>
      <label class="checkbox-label" title="每款游戏仅保留在当前分配的收藏夹中，自动从旧收藏夹移出并删除变空的旧夹（避免一游多夹）">
        <input type="checkbox" id="sg-exclusive" ${state.seriesExclusive ? "checked" : ""} /> 互斥防重
      </label>
      <label class="checkbox-label">
        <input type="checkbox" id="sg-ignore-hidden" ${state.ignoreHidden ? "checked" : ""} /> 忽略已隐藏
      </label>
      <div class="search-wrap">
        <span class="search-icon">${icon("search", 15)}</span>
        <input id="sg-search" class="input" style="width:170px" placeholder="筛选预览..." value="${esc(state.seriesSearch)}" />
      </div>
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
        <input type="checkbox" id="sg-replace" ${state.replaceAllStatic ? "checked" : ""} /> 替换全部旧静态夹
      </label>
      <button id="sg-apply" class="btn btn-primary">
        ${icon("check", 14)}
        <span class="tabular">应用分组到 Steam (${(prev.series?.length || 0) + (prev.standalone?.length || 0)})</span>
      </button>
    </div>

    <div class="scroll-area">
      ${
        st.needs_zh_count > 0
          ? `<div class="banner banner-warn">
              <div class="banner-body">
                ${icon("alertCircle", 15)}
                <strong>发现 <span class="tabular">${st.needs_zh_count}</span> 个分组当前为英文名称</strong>
                <span>为保证收藏夹全中文，建议先一键抓取缺失游戏中文名，再生成分组。</span>
              </div>
              <button id="sg-go-translate" class="btn btn-sm btn-warn">${icon("sparkles", 13)}<span>一键汉化缺失游戏</span></button>
            </div>`
          : `<div class="banner banner-info">
              <div class="banner-body">
                ${icon("check", 15)}
                <span>已全中文命名：识别 <strong class="tabular">${st.series_count || 0}</strong> 个系列夹（<span class="tabular">${st.series_games || 0}</span> 款）与 <strong class="tabular">${st.standalone_count || 0}</strong> 个独立夹。${state.seriesExclusive ? "已开启互斥防重。" : ""}</span>
              </div>
              ${Object.keys(state.overrides).length ? `<button id="sg-reset-ov" class="btn btn-sm btn-ghost">${icon("rotateCcw", 13)}<span>重置微调</span></button>` : ""}
            </div>`
      }

      <div class="section-heading">
        <span class="tabular">系列收藏夹（含库内单作系列 · ${seriesList.length}）</span>
        <span class="section-hint">可直接修改系列名，或点击游戏标签移除按钮将其拆出为独立游戏</span>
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
            <div class="series-reason">${esc(grp.reason)}</div>
            <div class="chip-list">
              ${grp.games
                .map(
                  (g) => `
                <span class="game-chip" title="${esc(g.original_name)}">
                  <span>${esc(g.display_name)}</span>
                  <button data-split-appid="${g.appid}" data-split-name="${esc(g.display_name)}" title="拆出为独立游戏收藏夹" aria-label="拆出">${icon("x", 12)}</button>
                </span>`
                )
                .join("")}
            </div>
          </div>`
                )
                .join("")
            : `<div class="empty-state" style="grid-column:1/-1">
                <div class="empty-state-icon">${icon("inbox", 20)}</div>
                <h3 class="empty-state-title">未识别出系列游戏</h3>
              </div>`
        }
      </div>

      ${
        state.standaloneMode === "own_name"
          ? `
        <div class="section-heading" style="margin-top:22px">
          <span class="tabular">独立游戏收藏夹（以自身中文名命名 · ${soloList.length}）</span>
          <span class="section-hint">点击「并入」可将漏网游戏归入任意系列</span>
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
  document.getElementById("sg-single-series").onchange = (e) => {
    state.singleSeriesToSeries = e.target.checked;
    reloadPreview();
  };
  document.getElementById("sg-exclusive").onchange = (e) => {
    state.seriesExclusive = e.target.checked;
    rerender();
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
          <input id="merge-target-inp" class="input" style="width:100%" placeholder="例如：控制、生化危机" />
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
        <p>
          即将写入 <strong>${allGroups.length}</strong> 个收藏夹到 Steam
          （${state.replaceAllStatic ? "替换全部旧静态收藏夹" : state.seriesExclusive ? "互斥防重模式：自动从旧夹移出并清理空夹" : "合并模式"}
          ${state.autoSort ? "，并联动按拼音首字母排序" : ""}）。<br><br>
          写入前会自动备份当前 Steam 收藏集文件，动态收藏集与“我的最爱/已隐藏”不受影响。
        </p>`,
      confirmText: "立即应用",
    });
    if (!dlg) return;
    try {
      const { task_id } = await apiPost("/api/schemes/apply", {
        groups: allGroups.map((g) => ({ name: g.name, appids: g.appids })),
        replace_all_static: state.replaceAllStatic,
        exclusive: state.seriesExclusive,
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

function renderGroupPreviewCards(groups, emptyTitle, emptyDesc) {
  if (!groups.length) {
    return `
      <div class="empty-state">
        <div class="empty-state-icon">${icon("layers", 20)}</div>
        <h3 class="empty-state-title">${esc(emptyTitle)}</h3>
        <p class="empty-state-desc">${esc(emptyDesc)}</p>
      </div>`;
  }
  return `
    <div class="section-heading">
      <span class="tabular">预览收藏夹（${groups.length}）</span>
      <span class="section-hint">可修改收藏夹中文名，或点击游戏标签移除按钮从本次预览剔除</span>
    </div>
    <div class="series-grid">
      ${groups
        .map(
          (grp, gIdx) => `
        <div class="series-card ${grp.needs_zh ? "needs-zh" : ""}">
          <div class="series-card-head">
            <input class="series-name-input scheme-grp-name" data-gidx="${gIdx}" value="${esc(grp.name)}" />
            <span class="pill pill-accent">${grp.count} 款</span>
          </div>
          <div class="series-reason">${esc(grp.reason)}</div>
          <div class="chip-list">
            ${grp.games
              .slice(0, 40)
              .map(
                (g) => `
              <span class="game-chip" title="${esc(g.original_name)}">
                <span>${esc(g.display_name)}</span>
                <button class="scheme-rem-game" data-gidx="${gIdx}" data-aid="${g.appid}" title="从此收藏夹预览移除" aria-label="移除">${icon("x", 12)}</button>
              </span>`
              )
              .join("")}
            ${grp.games.length > 40 ? `<span class="pill">其余 ${grp.games.length - 40} 款</span>` : ""}
          </div>
        </div>`
        )
        .join("")}
    </div>
  `;
}

function bindSchemePreviewCards(host, groups, rerender) {
  host.querySelectorAll(".scheme-grp-name").forEach((inp) => {
    inp.onchange = () => {
      const grp = groups[Number(inp.dataset.gidx)];
      const val = inp.value.trim();
      if (grp && val) grp.name = val;
    };
  });
  host.querySelectorAll(".scheme-rem-game").forEach((btn) => {
    btn.onclick = () => {
      const grp = groups[Number(btn.dataset.gidx)];
      const aid = Number(btn.dataset.aid);
      if (!grp) return;
      grp.appids = grp.appids.filter((x) => x !== aid);
      grp.games = grp.games.filter((g) => g.appid !== aid);
      grp.count = grp.appids.length;
      rerender();
    };
  });
}

async function applySchemeGroups(groups, { exclusive, replaceAll, autoSort, prefixStyle, label, appState, rerender }) {
  const valid = groups.filter((g) => g.appids.length > 0 && g.name.trim());
  if (!valid.length) {
    toast("没有可写入的收藏夹，请先在上方选择类型/厂商或启用一键全分", "err");
    return;
  }
  const dlg = await showDialog({
    title: `确认写入「${label}」方案到 Steam`,
    bodyHtml: `
      <p>
        即将写入 <strong>${valid.length}</strong> 个收藏夹到 Steam
        （${replaceAll ? "替换全部旧静态收藏夹" : exclusive ? "互斥模式：自动将相关游戏从其他旧夹移出并清理空夹" : "追加到新收藏夹（保留已有其他收藏夹）"}
        ${autoSort ? "，并联动首字母排序" : ""}）。
      </p>`,
    confirmText: "立即写入",
  });
  if (!dlg) return;
  try {
    const { task_id } = await apiPost("/api/schemes/apply", {
      groups: valid.map((g) => ({ name: g.name, appids: g.appids })),
      replace_all_static: replaceAll,
      exclusive,
      auto_sort: autoSort,
      prefix_style: prefixStyle,
    });
    runTaskModal(`写入${label}收藏夹`, task_id, async () => {
      resetClassifyDraft();
      await appState.refresh();
      rerender();
    });
  } catch (err) {
    toast(err.message, "err");
  }
}

function renderGenreSubTab(host, appState, rerender) {
  const prev = state.genrePreview;
  if (!prev) {
    host.innerHTML = skeletonCards(6);
    fetchGenrePreview()
      .then(rerender)
      .catch((err) => {
        host.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">${icon("alertCircle", 20)}</div>
            <h3 class="empty-state-title">加载游戏类型失败</h3>
            <p class="empty-state-desc">${esc(err.message)}</p>
          </div>`;
      });
    return;
  }

  const q = state.genreSearch.trim().toLowerCase();
  const facets = (prev.available_facets || []).filter(
    (f) => !q || f.name.toLowerCase().includes(q)
  );
  const groups = prev.groups || [];

  host.innerHTML = `
    <div class="toolbar">
      <select id="gn-source" class="select">
        <option value="both" ${state.genreSource === "both" ? "selected" : ""}>官方流派 + 中文标签</option>
        <option value="genres" ${state.genreSource === "genres" ? "selected" : ""}>仅 Steam 官方流派</option>
        <option value="tags" ${state.genreSource === "tags" ? "selected" : ""}>仅 Steam 商店标签</option>
      </select>
      <button id="gn-primary-all" class="btn">
        ${icon("sparkles", 14)}<span>按主类型一键全分（互斥）</span>
      </button>
      <button id="gn-clear" class="btn btn-ghost">清空已选</button>
      <label class="checkbox-label" title="勾选后每款游戏只保留在当前新建的类型夹中，会从其他旧夹移出">
        <input type="checkbox" id="gn-exclusive-apply" ${state.genreExclusiveApply ? "checked" : ""} /> 互斥防重
      </label>
      <div class="toolbar-spacer"></div>
      <label class="checkbox-label">
        <input type="checkbox" id="gn-autosort" ${state.autoSort ? "checked" : ""} /> 联动首字母排序
      </label>
      <button id="gn-apply" class="btn btn-primary" ${groups.length ? "" : "disabled"}>
        ${icon("check", 14)}
        <span class="tabular">写入类型收藏夹 (${groups.length})</span>
      </button>
    </div>

    <div class="scroll-area">
      <div class="facet-panel">
        <div class="facet-panel-head">
          <div>
            <strong>选择游戏类型（点击任一类型即可把同类型游戏收进一个收藏夹）</strong>
            <span class="muted tabular" style="margin-left:8px">已选 ${state.genreSelected.length} 个类型</span>
          </div>
          <div class="search-wrap">
            <span class="search-icon">${icon("search", 15)}</span>
            <input id="gn-search" class="input" style="width:220px" placeholder="搜索类型（动作、类魂、肉鸽）..." value="${esc(state.genreSearch)}" />
          </div>
        </div>
        <div class="facet-grid">
          ${facets
            .slice(0, 120)
            .map(
              (f) => `
            <button class="facet-chip ${state.genreSelected.includes(f.name) ? "selected" : ""}" data-facet="${esc(f.name)}">
              <span>${esc(f.name)}</span>
              <span class="facet-cnt">${f.count}</span>
            </button>`
            )
            .join("")}
        </div>
      </div>

      ${renderGroupPreviewCards(
        groups,
        "尚未选择游戏类型",
        "请在上方点击一个或多个游戏类型（如「动作」「角色扮演」「类魂」），或点击「按主类型一键全分（互斥）」生成预览。"
      )}
    </div>
  `;

  const reload = async () => {
    await fetchGenrePreview();
    rerender();
  };

  document.getElementById("gn-source").onchange = (e) => {
    state.genreSource = e.target.value;
    reload();
  };
  document.getElementById("gn-primary-all").onclick = () => {
    state.genreSelected = [];
    state.genreExclusivePrimary = true;
    state.genreExclusiveApply = true;
    reload();
  };
  document.getElementById("gn-clear").onclick = () => {
    state.genreSelected = [];
    state.genreExclusivePrimary = false;
    reload();
  };
  document.getElementById("gn-exclusive-apply").onchange = (e) => {
    state.genreExclusiveApply = e.target.checked;
  };
  document.getElementById("gn-autosort").onchange = (e) => {
    state.autoSort = e.target.checked;
  };
  document.getElementById("gn-search").oninput = (e) => {
    state.genreSearch = e.target.value;
    rerender();
    const el = document.getElementById("gn-search");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  host.querySelectorAll("[data-facet]").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.facet;
      state.genreExclusivePrimary = false;
      if (state.genreSelected.includes(name)) {
        state.genreSelected = state.genreSelected.filter((x) => x !== name);
      } else {
        state.genreSelected = [...state.genreSelected, name];
      }
      reload();
    };
  });

  bindSchemePreviewCards(host, groups, rerender);

  document.getElementById("gn-apply").onclick = () =>
    applySchemeGroups(groups, {
      exclusive: state.genreExclusiveApply,
      replaceAll: false,
      autoSort: state.autoSort,
      prefixStyle: state.prefixStyle,
      label: "按游戏类型",
      appState,
      rerender,
    });
}

function renderStudioSubTab(host, appState, rerender) {
  const prev = state.studioPreview;
  if (!prev) {
    host.innerHTML = skeletonCards(6);
    fetchStudioPreview()
      .then(rerender)
      .catch((err) => {
        host.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">${icon("alertCircle", 20)}</div>
            <h3 class="empty-state-title">加载游戏厂商失败</h3>
            <p class="empty-state-desc">${esc(err.message)}</p>
          </div>`;
      });
    return;
  }

  const q = state.studioSearch.trim().toLowerCase();
  const facets = (prev.available_facets || []).filter(
    (f) => !q || f.name.toLowerCase().includes(q)
  );
  const groups = prev.groups || [];

  host.innerHTML = `
    <div class="toolbar">
      <select id="st-role" class="select">
        <option value="publisher" ${state.studioRole === "publisher" ? "selected" : ""}>按发行商（育碧 / 卡普空 / V社等）</option>
        <option value="developer" ${state.studioRole === "developer" ? "selected" : ""}>按开发商</option>
        <option value="both" ${state.studioRole === "both" ? "selected" : ""}>开发商 + 发行商</option>
      </select>
      <select id="st-min" class="select">
        <option value="2" ${state.studioMinCount === 2 ? "selected" : ""}>自动仅显示 ≥2 款游戏的厂商</option>
        <option value="3" ${state.studioMinCount === 3 ? "selected" : ""}>自动仅显示 ≥3 款游戏的厂商</option>
        <option value="1" ${state.studioMinCount === 1 ? "selected" : ""}>显示全部厂商（含 1 款）</option>
      </select>
      <button id="st-clear" class="btn btn-ghost">清空指定（自动全分）</button>
      <label class="checkbox-label">
        <input type="checkbox" id="st-exclusive" ${state.studioExclusiveApply ? "checked" : ""} /> 互斥防重
      </label>
      <div class="toolbar-spacer"></div>
      <label class="checkbox-label">
        <input type="checkbox" id="st-autosort" ${state.autoSort ? "checked" : ""} /> 联动首字母排序
      </label>
      <button id="st-apply" class="btn btn-primary" ${groups.length ? "" : "disabled"}>
        ${icon("check", 14)}
        <span class="tabular">写入厂商收藏夹 (${groups.length})</span>
      </button>
    </div>

    <div class="scroll-area">
      <div class="facet-panel">
        <div class="facet-panel-head">
          <div>
            <strong>可点击指定要建夹的游戏厂商（不选则自动为满足数量阈值的厂商建夹）</strong>
            <span class="muted tabular" style="margin-left:8px">
              ${state.studioSelected.length ? `已指定 ${state.studioSelected.length} 家` : "当前：自动模式"}
            </span>
          </div>
          <div class="search-wrap">
            <span class="search-icon">${icon("search", 15)}</span>
            <input id="st-search" class="input" style="width:220px" placeholder="搜索厂商（育碧、卡普空、SE...）" value="${esc(state.studioSearch)}" />
          </div>
        </div>
        <div class="facet-grid">
          ${facets
            .slice(0, 100)
            .map(
              (f) => `
            <button class="facet-chip ${state.studioSelected.includes(f.name) ? "selected" : ""}" data-studio="${esc(f.name)}">
              <span>${esc(f.name)}</span>
              <span class="facet-cnt">${f.count}</span>
            </button>`
            )
            .join("")}
        </div>
      </div>

      ${renderGroupPreviewCards(
        groups,
        "当前筛选下没有满足数量的厂商",
        "可调低数量门槛，或直接在上方点击想要建夹的厂商标签。"
      )}
    </div>
  `;

  const reload = async () => {
    await fetchStudioPreview();
    rerender();
  };

  document.getElementById("st-role").onchange = (e) => {
    state.studioRole = e.target.value;
    state.studioSelected = [];
    reload();
  };
  document.getElementById("st-min").onchange = (e) => {
    state.studioMinCount = Number(e.target.value);
    reload();
  };
  document.getElementById("st-clear").onclick = () => {
    state.studioSelected = [];
    reload();
  };
  document.getElementById("st-exclusive").onchange = (e) => {
    state.studioExclusiveApply = e.target.checked;
    reload();
  };
  document.getElementById("st-autosort").onchange = (e) => {
    state.autoSort = e.target.checked;
  };
  document.getElementById("st-search").oninput = (e) => {
    state.studioSearch = e.target.value;
    rerender();
    const el = document.getElementById("st-search");
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  host.querySelectorAll("[data-studio]").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.studio;
      if (state.studioSelected.includes(name)) {
        state.studioSelected = state.studioSelected.filter((x) => x !== name);
      } else {
        state.studioSelected = [...state.studioSelected, name];
      }
      reload();
    };
  });

  bindSchemePreviewCards(host, groups, rerender);

  document.getElementById("st-apply").onclick = () =>
    applySchemeGroups(groups, {
      exclusive: state.studioExclusiveApply,
      replaceAll: false,
      autoSort: state.autoSort,
      prefixStyle: state.prefixStyle,
      label: "按游戏厂商",
      appState,
      rerender,
    });
}

function renderPlaystateSubTab(host, appState, rerender) {
  const prev = state.playstatePreview;
  if (!prev) {
    host.innerHTML = skeletonCards(4);
    fetchPlaystatePreview()
      .then(rerender)
      .catch((err) => {
        host.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">${icon("alertCircle", 20)}</div>
            <h3 class="empty-state-title">加载游玩状态失败</h3>
            <p class="empty-state-desc">${esc(err.message)}</p>
          </div>`;
      });
    return;
  }

  const facets = prev.available_facets || [];
  const groups = prev.groups || [];

  host.innerHTML = `
    <div class="toolbar">
      <button id="ps-all" class="btn btn-ghost">全选全部状态</button>
      <label class="checkbox-label">
        <input type="checkbox" id="ps-exclusive" ${state.playstateExclusiveApply ? "checked" : ""} /> 互斥防重（已安装与时长不重复）
      </label>
      <div class="toolbar-spacer"></div>
      <label class="checkbox-label">
        <input type="checkbox" id="ps-autosort" ${state.autoSort ? "checked" : ""} /> 联动首字母排序
      </label>
      <button id="ps-apply" class="btn btn-primary" ${groups.length ? "" : "disabled"}>
        ${icon("check", 14)}
        <span class="tabular">写入游玩状态收藏夹 (${groups.length})</span>
      </button>
    </div>

    <div class="scroll-area">
      <div class="facet-panel">
        <div class="facet-panel-head">
          <strong>点击选择需要创建的游玩状态收藏夹（不选则生成全部）</strong>
        </div>
        <div class="facet-grid">
          ${facets
            .map(
              (f) => `
            <button class="facet-chip ${state.playstateSelected.includes(f.name) ? "selected" : ""}" data-ps="${esc(f.name)}">
              <span>${esc(f.name)}</span>
              <span class="facet-cnt">${f.count}</span>
            </button>`
            )
            .join("")}
        </div>
      </div>

      ${renderGroupPreviewCards(groups, "暂无符合条件的游玩状态分组", "请调整筛选选项重试。")}
    </div>
  `;

  const reload = async () => {
    await fetchPlaystatePreview();
    rerender();
  };

  document.getElementById("ps-all").onclick = () => {
    state.playstateSelected = [];
    reload();
  };
  document.getElementById("ps-exclusive").onchange = (e) => {
    state.playstateExclusiveApply = e.target.checked;
    reload();
  };
  document.getElementById("ps-autosort").onchange = (e) => {
    state.autoSort = e.target.checked;
  };
  host.querySelectorAll("[data-ps]").forEach((btn) => {
    btn.onclick = () => {
      const name = btn.dataset.ps;
      if (state.playstateSelected.includes(name)) {
        state.playstateSelected = state.playstateSelected.filter((x) => x !== name);
      } else {
        state.playstateSelected = [...state.playstateSelected, name];
      }
      reload();
    };
  });

  bindSchemePreviewCards(host, groups, rerender);

  document.getElementById("ps-apply").onclick = () =>
    applySchemeGroups(groups, {
      exclusive: state.playstateExclusiveApply,
      replaceAll: false,
      autoSort: state.autoSort,
      prefixStyle: state.prefixStyle,
      label: "按游玩状态",
      appState,
      rerender,
    });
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
          <button id="mc-new" class="btn btn-sm">${icon("plus", 13)}<span>新建夹</span></button>
          <button id="mc-zh-names" class="btn btn-sm btn-ghost" title="把英文收藏夹名称智能建议为中文">${icon("languages", 13)}<span>汉化</span></button>
          <button id="mc-clean-empty" class="btn btn-sm btn-ghost" title="删除游戏数为 0 的空收藏夹">${icon("trash2", 13)}<span>清空气夹</span></button>
          <button id="mc-merge" class="btn btn-sm btn-ghost" title="将两个收藏夹合并为一个">${icon("gitMerge", 13)}<span>合并</span></button>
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
          <div class="col-divider"></div>
          ${draftCols
            .map(
              (c) => `
            <div class="col-item ${state.activeCol === c.id ? "active" : ""}" data-col="${esc(c.id)}" data-drop-col="${esc(c.id)}">
              <span class="col-item-name" title="${esc(c.name)}">${esc(c.name)}</span>
              <span class="pill">${c.appids.length}</span>
              <div class="col-item-actions">
                <button class="col-mini-btn" data-ren="${esc(c.id)}" title="重命名" aria-label="重命名">${icon("edit3", 12)}</button>
                <button class="col-mini-btn" data-del="${esc(c.id)}" title="删除" aria-label="删除">${icon("trash2", 12)}</button>
              </div>
            </div>`
            )
            .join("")}
        </div>
      </aside>

      <div class="classify-main">
        <div class="toolbar">
          <div class="search-wrap">
            <span class="search-icon">${icon("search", 15)}</span>
            <input id="mc-search" class="input" style="width:200px" placeholder="搜索游戏..." value="${esc(state.manualSearch)}" />
          </div>
          <select id="mc-filter" class="select">
            <option value="all" ${state.manualFilter === "all" ? "selected" : ""}>全部状态</option>
            <option value="installed" ${state.manualFilter === "installed" ? "selected" : ""}>仅已安装</option>
            <option value="unplayed" ${state.manualFilter === "unplayed" ? "selected" : ""}>从未玩过 (0h)</option>
            <option value="uncat" ${state.manualFilter === "uncat" ? "selected" : ""}>仅未分类</option>
          </select>
          <button id="mc-select-all" class="btn btn-sm btn-ghost tabular">全选当前 (${visibleGames.length})</button>
          <button id="mc-clear-sel" class="btn btn-sm btn-ghost ${state.selectedGames.size ? "" : "hidden"}">清空选择</button>
          <div class="toolbar-spacer"></div>
          ${state.dirty ? `<button id="mc-discard" class="btn btn-sm btn-ghost">${icon("rotateCcw", 13)}<span>撤销草稿</span></button>` : ""}
          <button id="mc-save" class="btn ${state.dirty ? "btn-primary" : ""}" ${state.dirty ? "" : "disabled"}>
            ${icon("check", 14)}
            <span>${state.dirty ? "保存变更到 Steam *" : "无待保存变更"}</span>
          </button>
        </div>

        <div class="scroll-area" id="mc-games-host">
          ${
            visibleGames.length
              ? `<div class="games-grid">${visibleGames
                  .map((g) => {
                    const cols = gameToCols.get(g.appid) || [];
                    const isSel = state.selectedGames.has(g.appid);
                    return `
                  <div class="game-card ${isSel ? "selected" : ""}"
                       draggable="true" data-appid="${g.appid}">
                    <div class="cover-box cover-box-compact">
                      <img src="/api/cover/${g.appid}" loading="lazy" alt=""
                           onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
                      <div class="cover-fallback" style="display:none">${esc(g.effective_name.slice(0, 2))}</div>
                      <div class="card-check">${isSel ? icon("check", 13) : ""}</div>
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
              : `<div class="empty-state">
                  <div class="empty-state-icon">${icon("inbox", 20)}</div>
                  <h3 class="empty-state-title">此视图下暂无游戏</h3>
                  <p class="empty-state-desc">选中右侧任意游戏卡片后，可直接拖拽到左侧收藏夹快速归类。</p>
                </div>`
          }
        </div>

        ${
          state.selectedGames.size
            ? `
          <div class="floating-bar">
            <strong class="tabular">已选 ${state.selectedGames.size} 款游戏</strong>
            <span class="muted">可直接拖到左侧收藏夹，或快速归类：</span>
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
      bodyHtml: `<p>将一次性备份并同步你的收藏夹修改到 Steam（删除 ${state.deletedIds.size} 个，保留/更新 ${draftCols.length} 个）。</p>`,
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
  const dupCount = Number(appState.data?.stats?.duplicate_games || 0);

  container.innerHTML = `
    <div class="toolbar toolbar-compact">
      <div class="segmented" id="classify-subtabs" role="group" aria-label="分类方案">
        <button data-sub="series" class="${state.subTab === "series" ? "active" : ""}">按系列 + 单作</button>
        <button data-sub="genre" class="${state.subTab === "genre" ? "active" : ""}">按游戏类型</button>
        <button data-sub="studio" class="${state.subTab === "studio" ? "active" : ""}">按游戏厂商</button>
        <button data-sub="playstate" class="${state.subTab === "playstate" ? "active" : ""}">按游玩状态</button>
        <button data-sub="manual" class="${state.subTab === "manual" ? "active" : ""}">极速手动拖拽</button>
      </div>
      <div class="toolbar-spacer"></div>
      ${
        dupCount > 0
          ? `<button id="btn-dedup-cols" class="btn btn-sm btn-warn">${icon("alertCircle", 13)}<span class="tabular">去重清理 (${dupCount})</span></button>`
          : ""
      }
    </div>
    <div id="classify-host" class="classify-host"></div>
  `;

  const host = document.getElementById("classify-host");
  const rerender = () => renderClassifyView(container, appState);

  document.querySelectorAll("#classify-subtabs button").forEach((btn) => {
    btn.onclick = () => {
      state.subTab = btn.dataset.sub;
      rerender();
    };
  });

  const dedupBtn = document.getElementById("btn-dedup-cols");
  if (dedupBtn) {
    dedupBtn.onclick = () => openDeduplicateDialog(appState, rerender);
  }

  if (state.subTab === "series") {
    renderSeriesSubTab(host, appState, rerender);
  } else if (state.subTab === "genre") {
    renderGenreSubTab(host, appState, rerender);
  } else if (state.subTab === "studio") {
    renderStudioSubTab(host, appState, rerender);
  } else if (state.subTab === "playstate") {
    renderPlaystateSubTab(host, appState, rerender);
  } else {
    renderManualSubTab(host, appState, rerender);
  }
}
