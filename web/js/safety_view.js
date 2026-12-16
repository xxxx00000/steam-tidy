import { apiGet, apiPost, esc, runTaskModal, showDialog, skeletonRows, toast } from "./api.js";
import { icon } from "./icons.js";

export async function renderSafetyView(container, appState) {
  container.innerHTML = skeletonRows(5);
  let status;
  try {
    status = await apiGet("/api/safety/status");
  } catch (err) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-state-icon">${icon("alertCircle", 20)}</div>
        <h3 class="empty-state-title">读取安全守护状态失败</h3>
        <p class="empty-state-desc">${esc(err.message)}</p>
      </div>`;
    return;
  }

  const env = appState.data.env || {};
  const settings = appState.data.settings || {};
  const drifted = status.drifted || [];
  const backups = status.backups || [];

  container.innerHTML = `
    <div class="scroll-area">
      <div class="cards-2col">
        <!-- Name Guard & Lock -->
        <div class="panel-card">
          <h3>中文名防覆盖守护</h3>
          <div class="kv-list">
            <div class="kv-k">缓存类型</div><div>${esc(env.cache_desc || "-")}</div>
            <div class="kv-k">只读锁定</div>
            <div>
              ${
                status.locked_files > 0
                  ? `<span class="pill pill-green">已锁定 ${status.locked_files}/${status.total_cache_files} 个缓存文件</span>`
                  : `<span class="pill pill-amber">未锁定（Steam 更新时可能覆盖少量中文名）</span>`
              }
            </div>
            <div class="kv-k">覆盖检测</div><div>${esc(status.drift_summary || "正常")}</div>
          </div>
          <div class="inline-row" style="flex-wrap:wrap">
            <button id="sf-lock" class="btn btn-sm btn-success">${icon("lock", 13)}<span>开启只读锁定</span></button>
            <button id="sf-unlock" class="btn btn-sm btn-ghost">${icon("unlock", 13)}<span>解除只读锁定</span></button>
            <button id="sf-repair" class="btn btn-sm btn-primary" ${drifted.length ? "" : "disabled"}>
              ${icon("refreshCw", 13)}
              <span class="tabular">补写被覆盖名称 (${drifted.length})</span>
            </button>
          </div>
          ${
            drifted.length
              ? `<div class="drift-list">
                  ${drifted
                    .map(
                      (d) => `<div class="drift-row">
                        <strong>${esc(d.expected_zh)}</strong>
                        <span class="muted">${icon("arrowLeft", 12)}</span>
                        <span class="muted">${esc(d.current_name)}</span>
                      </div>`
                    )
                    .join("")}
                 </div>`
              : ""
          }
        </div>

        <!-- Settings & Profile Import/Export -->
        <div class="panel-card">
          <h3>环境设置与方案迁移</h3>
          <div>
            <label class="field-label" for="sf-steam-root">Steam 安装目录</label>
            <div class="inline-row">
              <input id="sf-steam-root" class="input flex-1" value="${esc(env.steam_root || "")}" />
              <button id="sf-save-root" class="btn btn-sm">切换</button>
            </div>
          </div>
          <div>
            <label class="field-label" for="sf-proxy">网络代理（可选，如 http://127.0.0.1:7890，抓取慢时使用）</label>
            <div class="inline-row">
              <input id="sf-proxy" class="input flex-1" value="${esc(settings.proxy || "")}" placeholder="留空直连" />
              <button id="sf-save-proxy" class="btn btn-sm">保存</button>
            </div>
          </div>
          <label class="checkbox-label">
            <input type="checkbox" id="sf-all-known" ${settings.all_known ? "checked" : ""} /> 扫描本地缓存中全部已知游戏（含家庭共享）
          </label>
          <div class="divider-top">
            <button id="sf-export" class="btn btn-sm">${icon("download", 13)}<span>导出中文译名与方案 (.json)</span></button>
            <button id="sf-import" class="btn btn-sm btn-ghost">${icon("upload", 13)}<span>导入方案 (.json)</span></button>
            <input type="file" id="sf-import-file" accept=".json" class="hidden" />
          </div>
        </div>

        <!-- Backups -->
        <div class="panel-card panel-card-wide">
          <h3>历史自动备份（每次写入 Steam 前自动创建）</h3>
          ${
            backups.length
              ? `
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>备份名称</th>
                    <th>类型</th>
                    <th>时间</th>
                    <th style="width:120px">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${backups
                    .map(
                      (b) => `
                    <tr>
                      <td class="row-title mono">${esc(b.name)}</td>
                      <td><span class="pill">${b.kind === "full" ? "完整备份" : b.kind === "collections" ? "收藏夹备份" : "游戏名缓存"}</span></td>
                      <td class="row-sub">${new Date(b.mtime * 1000).toLocaleString()}</td>
                      <td><button class="btn btn-sm btn-warn sf-restore-btn" data-bname="${esc(b.name)}">${icon("rotateCcw", 13)}<span>恢复备份</span></button></td>
                    </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`
              : `<div class="muted">暂无历史备份（首次写入 Steam 后会自动生成）。</div>`
          }
        </div>
      </div>
    </div>
  `;

  document.getElementById("sf-lock").onclick = async () => {
    try {
      const r = await apiPost("/api/safety/lock", {});
      toast(`已锁定 ${r.locked} 个缓存文件`);
      await appState.refresh();
      renderSafetyView(container, appState);
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.getElementById("sf-unlock").onclick = async () => {
    try {
      const r = await apiPost("/api/safety/unlock", {});
      toast(`已解除 ${r.unlocked} 个文件的只读锁定`);
      await appState.refresh();
      renderSafetyView(container, appState);
    } catch (err) {
      toast(err.message, "err");
    }
  };

  document.getElementById("sf-repair").onclick = async () => {
    const { task_id } = await apiPost("/api/safety/repair-drift", { restart: true, lock: true });
    runTaskModal("补写被覆盖的中文名", task_id, async () => {
      await appState.refresh();
      renderSafetyView(container, appState);
    });
  };

  document.getElementById("sf-save-root").onclick = async () => {
    const root = document.getElementById("sf-steam-root").value.trim();
    if (!root) return;
    await apiPost("/api/rescan", { steam_root: root });
    await appState.refresh();
    toast("已切换 Steam 目录");
    renderSafetyView(container, appState);
  };

  document.getElementById("sf-save-proxy").onclick = async () => {
    const proxy = document.getElementById("sf-proxy").value.trim();
    await apiPost("/api/settings", { proxy });
    toast("代理设置已保存");
  };

  document.getElementById("sf-all-known").onchange = async (e) => {
    await apiPost("/api/settings", { all_known: e.target.checked });
    await appState.refresh();
    toast("已更新扫描范围");
  };

  document.getElementById("sf-export").onclick = async () => {
    try {
      const prof = await apiGet("/api/export/profile");
      const blob = new Blob([JSON.stringify(prof, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `steam-tidy-profile-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast("方案文件已导出");
    } catch (err) {
      toast(err.message, "err");
    }
  };

  const fileInput = document.getElementById("sf-import-file");
  document.getElementById("sf-import").onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const f = fileInput.files?.[0];
    if (!f) return;
    try {
      const json = JSON.parse(await f.text());
      const res = await apiPost("/api/import/profile", json);
      toast(`已导入 ${res.imported_names} 条中文译名配置`);
      await appState.refresh();
      renderSafetyView(container, appState);
    } catch (err) {
      toast(`导入失败：${err.message}`, "err");
    } finally {
      fileInput.value = "";
    }
  };

  container.querySelectorAll(".sf-restore-btn").forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.bname;
      const dlg = await showDialog({
        title: `确认恢复备份 ${name}`,
        bodyHtml: `<p>将用该备份还原 Steam 缓存或收藏集，恢复前会自动为当前状态再做一次备份。</p>`,
        confirmText: "确认恢复",
        danger: true,
      });
      if (!dlg) return;
      const { task_id } = await apiPost("/api/safety/restore", { name, restart: true });
      runTaskModal(`恢复备份 ${name}`, task_id, async () => {
        await appState.refresh();
        renderSafetyView(container, appState);
      });
    };
  });
}
