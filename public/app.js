const state = {
  token: localStorage.getItem("agenthub_token") || "",
  connections: [],
  testSuites: [],
  packages: [],
  selectedPackage: null,
  selectedVersion: null,
  currentRunId: null,
  currentRunSource: null,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = `toast${isError ? " error" : ""}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.add("hidden"), 4500);
}

function authHeaders(extra = {}) {
  const headers = { ...extra };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  return headers;
}

async function api(path, options = {}) {
  const headers = authHeaders(options.headers || {});
  let body = options.body;
  if (body !== undefined && typeof body !== "string" && !(body instanceof Blob) && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const response = await fetch(path, { ...options, headers, body });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!response.ok) {
    const message = payload && typeof payload === "object" ? payload.error || JSON.stringify(payload) : String(payload || response.statusText);
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

async function downloadZip(path, options = {}) {
  const response = await fetch(path, { ...options, headers: authHeaders(options.headers || {}) });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `HTTP ${response.status}`);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const filename = match ? match[1] : "agenthub-export.zip";
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function switchTab(tab) {
  $$(".tab").forEach((button) => button.classList.toggle("active", button.dataset.tab === tab));
  $$(".panel").forEach((panel) => panel.classList.toggle("active", panel.id === `tab-${tab}`));
  const loaders = {
    packages: loadPackages,
    imports: loadImports,
    connections: loadConnections,
    runs: loadRunsTab,
    audit: loadAudit,
  };
  loaders[tab]?.().catch((error) => toast(error.message, true));
}

function showError(error) {
  const details = error?.payload?.details;
  toast(`${error.message}${details ? `\n${JSON.stringify(details).slice(0, 800)}` : ""}`, true);
}

function versionBadge(status) {
  return `<span class="badge ${esc(status)}">${esc(status)}</span>`;
}

function renderIssues(validation) {
  if (!validation) return "";
  const issues = validation.issues || [];
  if (issues.length === 0) return `<p class="muted small">校验通过（无问题）</p>`;
  return `<ul class="issues">${issues
    .map(
      (issue) =>
        `<li class="${esc(issue.severity)}"><b>${esc(issue.severity)}</b> · ${esc(issue.code)}${issue.path ? ` · <code>${esc(issue.path)}</code>` : ""}<br/>${esc(issue.message)}</li>`,
    )
    .join("")}</ul>`;
}

// ------------------------------------------------------------ packages
async function loadPackages() {
  const q = $("#package-search").value.trim();
  const payload = q
    ? await api(`/api/v1/search?q=${encodeURIComponent(q)}&limit=50`)
    : await api("/api/v1/packages");
  state.packages = payload.items || payload.packages || [];
  const list = $("#package-list");
  if (state.packages.length === 0) {
    list.innerHTML = q
      ? `<p class="muted">没有匹配 “${esc(q)}” 的 Agent 配置包，换个关键词试试。</p>`
      : `<p class="muted">暂无配置包。先到“导入”页上传一个 zip。</p>`;
    return;
  }
  list.innerHTML = state.packages
    .map(
      (pkg) => `
      <div class="item${state.selectedPackage === pkg.name ? " selected" : ""}" data-pkg="${esc(pkg.name)}">
        <div class="title"><span>${esc(pkg.title)}</span><span class="badge">${esc(pkg.latestVersion || "-")}</span></div>
        <div class="meta">${esc(pkg.name)} · ${pkg.versionCount} 个版本${pkg.score ? ` · 匹配分 ${esc(pkg.score)}` : ""}${pkg.tags?.length ? ` · ${pkg.tags.map(esc).join(", ")}` : ""}</div>
        <div class="meta">${esc(pkg.description || "")}</div>
        ${pkg.whenToUse ? `<div class="meta">适用：${esc(pkg.whenToUse)}</div>` : ""}
        ${pkg.skills?.length ? `<div class="meta">技能：${pkg.skills.map(esc).join(", ")}</div>` : ""}
        ${pkg.prompts?.length ? `<div class="meta">推荐提示：${esc(pkg.prompts[0])}${pkg.prompts.length > 1 ? ` 等 ${pkg.prompts.length} 条` : ""}</div>` : ""}
      </div>`,
    )
    .join("");
  list.querySelectorAll(".item").forEach((el) => el.addEventListener("click", () => selectPackage(el.dataset.pkg)));
}

async function selectPackage(name) {
  state.selectedPackage = name;
  renderPackages();
  try {
    const payload = await api(`/api/v1/packages/${encodeURIComponent(name)}`);
    const versions = (payload.versions || []).slice().reverse();
    const container = $("#package-detail");
    container.innerHTML = `
      <h2>${esc(payload.package.title)} <span class="muted small">${esc(payload.package.name)}</span></h2>
      <p class="muted">${esc(payload.package.description || "")}</p>
      <h3>版本</h3>
      <div class="list">
        ${versions
          .map(
            (version) => `
          <div class="item" data-version="${esc(version.version)}">
            <div class="title"><span>${esc(version.version)} ${versionBadge(version.status)}</span><span class="muted small">${esc(version.createdAt)}</span></div>
            <div class="meta"><code>${esc(version.digest)}</code></div>
          </div>`,
          )
          .join("")}
      </div>
      ${versions.length ? `<button id="export-latest" class="btn" type="button">导出选中版本 zip</button>` : ""}
      <div id="version-detail"></div>
    `;
    container.querySelectorAll("[data-version]").forEach((el) =>
      el.addEventListener("click", () => selectVersion(name, el.dataset.version)),
    );
    const latestVersion = versions[0]?.version;
    if (latestVersion) {
      container.querySelector("#export-latest")?.addEventListener("click", () =>
        downloadZip(`/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(latestVersion)}/export`).catch(showError),
      );
    }
  } catch (error) {
    showError(error);
  }
}

function renderPackages() {
  $$("#package-list .item").forEach((el) => el.classList.toggle("selected", el.dataset.pkg === state.selectedPackage));
}

async function selectVersion(name, version) {
  state.selectedVersion = { name, version };
  try {
    const payload = await api(`/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}`);
    const v = payload.version;
    const manifest = v.manifest || {};
    const detail = $("#version-detail");
    detail.innerHTML = `
      <hr />
      <h3>${esc(name)}@${esc(version)} ${versionBadge(v.status)}</h3>
      <dl class="kv">
        <dt>标题</dt><dd>${esc(v.title)}</dd>
        <dt>描述</dt><dd>${esc(v.description || "")}</dd>
        <dt>摘要</dt><dd><code>${esc(v.digest)}</code></dd>
        <dt>来源</dt><dd>${esc(JSON.stringify(v.source || {}))}</dd>
        <dt>标签</dt><dd>${(manifest.tags || []).map(esc).join(", ")}</dd>
      </dl>
      <div class="row">
        <button id="validate-version" class="btn" type="button">重新校验</button>
        ${v.status !== "published" ? `<button id="publish-version" class="btn" type="button">发布</button>` : ""}
        ${v.status !== "deprecated" ? `<button id="deprecate-version" class="btn" type="button">弃用</button>` : ""}
        <button id="export-version" class="btn" type="button">下载 zip</button>
      </div>
      <h3>校验</h3>
      <div id="version-validation">${renderIssues(payload.validation)}</div>
      <h3>文件</h3>
      <div class="file-list">${payload.files
        .map((file) => `<button class="btn" type="button" data-file="${esc(file)}">${esc(file)}</button>`)
        .join("")}</div>
      <pre id="file-preview" class="hidden"></pre>
      <h3>Agent 修复建议</h3>
      <div class="row">
        <select id="fix-connection">${connectionOptions()}</select>
        <button id="fix-propose" class="btn" type="button">生成修复建议</button>
      </div>
      <div id="fix-result"></div>
    `;
    detail.querySelectorAll("[data-file]").forEach((el) =>
      el.addEventListener("click", async () => {
        try {
          const file = await api(
            `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/files/${el.dataset.file.split("/").map(encodeURIComponent).join("/")}`,
          );
          const preview = detail.querySelector("#file-preview");
          preview.classList.remove("hidden");
          preview.textContent = file.content !== undefined ? file.content : `[binary ${file.size} bytes base64]\n${file.base64}`;
        } catch (error) {
          showError(error);
        }
      }),
    );
    detail.querySelector("#validate-version")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const report = await api(
          `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/validate`,
          { method: "POST" },
        );
        detail.querySelector("#version-validation").innerHTML = renderIssues(report);
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
      }
    });
    detail.querySelector("#publish-version")?.addEventListener("click", async () => {
      try {
        await api(`/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/publish`, { method: "POST" });
        toast("已发布");
        await selectPackage(name);
        await selectVersion(name, version);
      } catch (error) {
        showError(error);
      }
    });
    detail.querySelector("#deprecate-version")?.addEventListener("click", async () => {
      try {
        await api(`/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/deprecate`, { method: "POST" });
        toast("已弃用");
        await selectPackage(name);
        await selectVersion(name, version);
      } catch (error) {
        showError(error);
      }
    });
    detail.querySelector("#export-version")?.addEventListener("click", () =>
      downloadZip(`/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/export`).catch(showError),
    );
    detail.querySelector("#fix-propose")?.addEventListener("click", async (event) => {
      const connectionId = detail.querySelector("#fix-connection").value;
      if (!connectionId) {
        toast("先选择一个 Agent 连接", true);
        return;
      }
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = "生成中…";
      try {
        const proposal = await api(
          `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/fix-proposals`,
          { method: "POST", body: { connectionId } },
        );
        const target = detail.querySelector("#fix-result");
        target.innerHTML = `
          <div class="card">
            <p><b>建议：</b>${esc(proposal.summary || "(无摘要)")} <span class="badge">${esc(proposal.status)}</span></p>
            <p class="muted small">修改文件：${proposal.edits.map((edit) => esc(edit.path)).join(", ")}</p>
            ${renderIssues(proposal.proposedReport)}
            <div class="row">
              <input id="fix-version" placeholder="新版本号（默认 patch+1）" />
              <label class="small"><input id="fix-publish" type="checkbox" /> 直接发布</label>
              <button id="fix-apply" class="btn primary" type="button">应用修改</button>
            </div>
          </div>
        `;
        target.querySelector("#fix-apply").addEventListener("click", async (applyEvent) => {
          const applyButton = applyEvent.currentTarget;
          applyButton.disabled = true;
          try {
            const versionInput = target.querySelector("#fix-version").value.trim();
            const publish = target.querySelector("#fix-publish").checked;
            const applied = await api(`/api/v1/fix-proposals/${encodeURIComponent(proposal.id)}/apply`, {
              method: "POST",
              body: { ...(versionInput ? { version: versionInput } : {}), publish },
            });
            toast(`已生成 ${applied.version.packageName}@${applied.version.version}`);
            await selectPackage(applied.version.packageName);
            await selectVersion(applied.version.packageName, applied.version.version);
          } catch (error) {
            showError(error);
            applyButton.disabled = false;
          }
        });
      } catch (error) {
        showError(error);
      } finally {
        button.disabled = false;
        button.textContent = "生成修复建议";
      }
    });
  } catch (error) {
    showError(error);
  }
}

function connectionOptions(selected) {
  if (state.connections.length === 0) return `<option value="">（无连接，请先创建）</option>`;
  return state.connections
    .map(
      (conn) =>
        `<option value="${esc(conn.id)}"${selected === conn.id ? " selected" : ""}>${esc(conn.name)} (${esc(conn.kind)})${conn.hasKey ? "" : " · 无 Key"}</option>`,
    )
    .join("");
}

// ------------------------------------------------------------- imports
function renderImportPreview(payload) {
  const { import: row, validation } = payload;
  const report = row.report || {};
  const container = $("#import-result");
  container.innerHTML = `
    <div class="card">
      <h3>${esc(row.packageName)}@${esc(row.packageVersion)} <span class="badge">${esc(row.status)}</span></h3>
      <dl class="kv">
        <dt>格式</dt><dd>${esc(row.format)}</dd>
        <dt>需要复核</dt><dd>${report.requiresReview ? "是" : "否"}</dd>
        <dt>映射文件</dt><dd>${(report.mapped || []).length}</dd>
        <dt>不支持项</dt><dd>${(report.unsupported || []).length}</dd>
        <dt>摘要</dt><dd><code>${esc(row.digest || "")}</code></dd>
      </dl>
      ${validation ? renderIssues(validation) : ""}
      ${
        (report.unsupported || []).length
          ? `<details><summary>不支持的内容（${report.unsupported.length}）</summary><pre>${esc(JSON.stringify(report.unsupported, null, 2))}</pre></details>`
          : ""
      }
      <div class="row">
        <label class="small"><input id="import-replace" type="checkbox" /> 覆盖同版本（replace）</label>
        <button id="apply-draft" class="btn" type="button">应用为草稿</button>
        <button id="apply-publish" class="btn primary" type="button">校验并发布</button>
        <button id="discard-import" class="btn danger" type="button">丢弃</button>
      </div>
    </div>
  `;
  const apply = async (publish) => {
    try {
      const result = await api(`/api/v1/imports/${encodeURIComponent(row.id)}/apply`, {
        method: "POST",
        body: { publish, replace: container.querySelector("#import-replace").checked },
      });
      toast(`已应用 ${result.version.packageName}@${result.version.version}`);
      await loadImports();
      await loadPackages();
    } catch (error) {
      showError(error);
    }
  };
  container.querySelector("#apply-draft").addEventListener("click", () => apply(false));
  container.querySelector("#apply-publish").addEventListener("click", () => apply(true));
  container.querySelector("#discard-import").addEventListener("click", async () => {
    try {
      await api(`/api/v1/imports/${encodeURIComponent(row.id)}/discard`, { method: "POST" });
      toast("已丢弃");
      $("#import-result").innerHTML = "";
      await loadImports();
    } catch (error) {
      showError(error);
    }
  });
}

async function loadImports() {
  const payload = await api("/api/v1/imports");
  const list = $("#import-list");
  const rows = payload.imports || [];
  if (rows.length === 0) {
    list.innerHTML = `<p class="muted">暂无导入记录</p>`;
    return;
  }
  list.innerHTML = rows
    .map(
      (row) => `
      <div class="item" data-import="${esc(row.id)}">
        <div class="title"><span>${esc(row.packageName || "(unknown)")}@${esc(row.packageVersion || "?")}</span><span class="badge ${esc(row.status)}">${esc(row.status)}</span></div>
        <div class="meta">${esc(row.format)} · ${esc(row.filename || row.sourcePath || "")} · ${esc(row.createdAt)}</div>
      </div>`,
    )
    .join("");
  list.querySelectorAll("[data-import]").forEach((el) =>
    el.addEventListener("click", async () => {
      try {
        const described = await api(`/api/v1/imports/${encodeURIComponent(el.dataset.import)}`);
        renderImportPreview(described);
      } catch (error) {
        showError(error);
      }
    }),
  );
}

async function uploadImport() {
  const file = $("#import-file").files[0];
  if (!file) {
    toast("请选择一个 zip 文件", true);
    return;
  }
  const button = $("#import-upload");
  button.disabled = true;
  try {
    const payload = await api(`/api/v1/imports?filename=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: file,
    });
    renderImportPreview(payload);
    await loadImports();
    toast("导入预览已生成");
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
}

// --------------------------------------------------------- connections
async function loadConnections() {
  const payload = await api("/api/v1/connections");
  state.connections = payload.connections || [];
  renderConnections();
  refreshConnectionSelects();
}

function renderConnections() {
  const list = $("#connection-list");
  if (state.connections.length === 0) {
    list.innerHTML = `<p class="muted">还没有配置 Agent 连接。</p>`;
    return;
  }
  list.innerHTML = state.connections
    .map(
      (conn) => `
      <div class="item">
        <div class="title"><span>${esc(conn.name)}</span><span class="badge">${esc(conn.kind)}</span></div>
        <div class="meta">${esc(conn.baseUrl)} · 项目 ${esc(conn.defaultProjectId || "-")}</div>
        <div class="meta">Key: ${conn.hasKey ? `已保存 ${esc(conn.keyHint || "")}` : "未配置"} · 用途: ${(conn.purposes || []).map(esc).join(", ")}</div>
        <div class="meta">健康: ${conn.lastHealth ? `${conn.lastHealth.ok ? "OK" : "失败"} · ${esc(conn.lastHealth.checkedAt || "")}${conn.lastHealth.error ? ` · ${esc(conn.lastHealth.error)}` : ""}` : "未测试"}</div>
        <div class="row" style="margin-top:8px">
          <button class="btn" type="button" data-test-conn="${esc(conn.id)}">测试连接</button>
          <button class="btn danger" type="button" data-delete-conn="${esc(conn.id)}">删除</button>
        </div>
      </div>`,
    )
    .join("");
  list.querySelectorAll("[data-test-conn]").forEach((el) =>
    el.addEventListener("click", async () => {
      el.disabled = true;
      try {
        const health = await api(`/api/v1/connections/${encodeURIComponent(el.dataset.testConn)}/test`, { method: "POST" });
        toast(health.ok ? "连接成功" : `连接失败：${health.error || "unknown"}`, !health.ok);
        await loadConnections();
      } catch (error) {
        showError(error);
      } finally {
        el.disabled = false;
      }
    }),
  );
  list.querySelectorAll("[data-delete-conn]").forEach((el) =>
    el.addEventListener("click", async () => {
      if (!confirm("删除这个连接？已保存的 API Key 也会删除。")) return;
      try {
        await api(`/api/v1/connections/${encodeURIComponent(el.dataset.deleteConn)}`, { method: "DELETE" });
        toast("已删除");
        await loadConnections();
      } catch (error) {
        showError(error);
      }
    }),
  );
}

function refreshConnectionSelects() {
  const runSelect = $("#run-connection");
  if (runSelect) runSelect.innerHTML = connectionOptions(runSelect.value);
  const fixSelect = document.querySelector("#fix-connection");
  if (fixSelect) fixSelect.innerHTML = connectionOptions(fixSelect.value);
}

async function createConnection(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const purposes = form.getAll("purpose").map(String);
  const body = {
    name: form.get("name"),
    kind: form.get("kind"),
    baseUrl: form.get("baseUrl"),
    ...(form.get("apiKey") ? { apiKey: form.get("apiKey") } : {}),
    ...(form.get("defaultProjectId") ? { defaultProjectId: form.get("defaultProjectId") } : {}),
    purposes,
  };
  try {
    const created = await api("/api/v1/connections", { method: "POST", body });
    toast(`已创建连接 ${created.name}`);
    event.currentTarget.reset();
    await loadConnections();
  } catch (error) {
    showError(error);
  }
}

// ---------------------------------------------------------------- runs
async function loadRunsTab() {
  await loadConnections();
  const suitesPayload = await api("/api/v1/test-suites");
  state.testSuites = suitesPayload.testSuites || [];
  $("#run-suite").innerHTML = state.testSuites.length
    ? state.testSuites.map((suite) => `<option value="${esc(suite.id)}">${esc(suite.name)} (${esc(suite.id.slice(0, 8))})</option>`).join("")
    : `<option value="">（无测试套件，请先在下方创建）</option>`;
  await loadRuns();
}

async function loadRuns() {
  const payload = await api("/api/v1/runs");
  const list = $("#run-list");
  const runs = payload.runs || [];
  if (runs.length === 0) {
    list.innerHTML = `<p class="muted">暂无运行记录</p>`;
    return;
  }
  list.innerHTML = runs
    .map(
      (run) => `
      <div class="item${state.currentRunId === run.id ? " selected" : ""}" data-run="${esc(run.id)}">
        <div class="title"><span>${esc(run.purpose)} · ${esc(run.id.slice(0, 8))}</span><span class="badge ${esc(run.status)}">${esc(run.status)}</span></div>
        <div class="meta">${esc(run.createdAt)}${run.error ? ` · ${esc(run.error)}` : ""}</div>
      </div>`,
    )
    .join("");
  list.querySelectorAll("[data-run]").forEach((el) => el.addEventListener("click", () => openRun(el.dataset.run)));
}

async function createRun(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const purpose = form.get("purpose");
  const body = {
    connectionId: form.get("connectionId"),
    purpose,
    uiPolicy: form.get("uiPolicy"),
  };
  if (purpose === "runtime-test") {
    if (!form.get("testSuiteId")) {
      toast("请先创建并选择测试套件", true);
      return;
    }
    body.testSuiteId = form.get("testSuiteId");
  } else {
    body.prompt = form.get("prompt");
  }
  const packageName = String(form.get("packageName") || "").trim();
  if (packageName) {
    const [name, version] = packageName.split("@");
    body.package = version ? { name, version } : { name };
  }
  try {
    const created = await api("/api/v1/runs", { method: "POST", body });
    toast(`已发起运行 ${created.run.id.slice(0, 8)}`);
    await loadRuns();
    await openRun(created.run.id, created.eventsUrl);
  } catch (error) {
    showError(error);
  }
}

function toggleRunFields() {
  const purpose = $("#run-purpose").value;
  $("#prompt-field").classList.toggle("hidden", purpose === "runtime-test");
  $("#suite-field").classList.toggle("hidden", purpose !== "runtime-test");
}

async function createTestSuite() {
  const raw = $("#suite-json").value.trim();
  let spec;
  try {
    spec = JSON.parse(raw);
  } catch {
    toast("测试套件必须是合法 JSON", true);
    return;
  }
  try {
    const suite = await api("/api/v1/test-suites", { method: "POST", body: { spec } });
    $("#suite-message").textContent = `已保存：${suite.name} (${suite.id})`;
    toast("测试套件已保存");
    await loadRunsTab();
  } catch (error) {
    showError(error);
  }
}

async function openRun(runId, eventsUrl) {
  state.currentRunId = runId;
  if (state.currentRunSource) {
    state.currentRunSource.close();
    state.currentRunSource = null;
  }
  const view = $("#run-view");
  view.innerHTML = `<p class="muted">加载运行…</p>`;
  try {
    const { run } = await api(`/api/v1/runs/${encodeURIComponent(runId)}`);
    renderRunDetail(run);
    const log = $("#event-log");
    // EventSource cannot set Authorization; use fetch streaming when a token is configured.
    if (state.token) {
      await streamEventsWithAuth(runId, log);
    } else {
      const es = new EventSource(eventsUrl || `/api/v1/runs/${encodeURIComponent(runId)}/events`);
      state.currentRunSource = es;
      es.onmessage = (event) => appendRunEvent(JSON.parse(event.data), log);
      es.onerror = () => {
        es.close();
        if (state.currentRunSource === es) state.currentRunSource = null;
        refreshRunDetail(runId);
      };
    }
  } catch (error) {
    showError(error);
  }
}

function renderRunDetail(run) {
  const view = $("#run-view");
  const summary = run.summary ? `<pre>${esc(JSON.stringify(run.summary, null, 2))}</pre>` : "";
  view.innerHTML = `
    <div class="row" style="justify-content:space-between">
      <div><b>${esc(run.id)}</b> ${versionBadge(run.status)} <span class="muted small">${esc(run.purpose)}</span></div>
      <div class="row">
        ${["queued", "running"].includes(run.status) ? `<button id="cancel-run" class="btn danger" type="button">取消运行</button>` : ""}
        <button id="refresh-run" class="btn" type="button">刷新状态</button>
      </div>
    </div>
    <dl class="kv">
      <dt>连接</dt><dd>${esc(run.connectionId)}</dd>
      <dt>会话</dt><dd>${esc(run.sessionId || "-")}</dd>
      <dt>错误</dt><dd>${esc(run.error || "-")}</dd>
    </dl>
    ${summary}
    <h3>事件</h3>
    <div id="event-log" class="event-log"></div>
  `;
  view.querySelector("#cancel-run")?.addEventListener("click", async () => {
    try {
      await api(`/api/v1/runs/${encodeURIComponent(run.id)}/cancel`, { method: "POST" });
      toast("已请求取消");
      await refreshRunDetail(run.id);
    } catch (error) {
      showError(error);
    }
  });
  view.querySelector("#refresh-run")?.addEventListener("click", () => refreshRunDetail(run.id));
}

async function refreshRunDetail(runId) {
  try {
    if (state.currentRunSource) {
      state.currentRunSource.close();
      state.currentRunSource = null;
    }
    const { run } = await api(`/api/v1/runs/${encodeURIComponent(runId)}`);
    if (state.currentRunId === runId) {
      renderRunDetail(run);
      const log = $("#event-log");
      if (state.token) await streamEventsWithAuth(runId, log);
      else {
        const es = new EventSource(`/api/v1/runs/${encodeURIComponent(runId)}/events`);
        state.currentRunSource = es;
        es.onmessage = (event) => appendRunEvent(JSON.parse(event.data), log);
        es.onerror = () => {
          es.close();
          if (state.currentRunSource === es) state.currentRunSource = null;
        };
      }
    }
    await loadRuns();
  } catch (error) {
    showError(error);
  }
}

function appendRunEvent(row, log) {
  if (!log) return;
  const type = row.type || row.payload?.type || "event";
  const payload = row.payload ?? row;
  const div = document.createElement("div");
  div.className = `ev ${String(type).replaceAll(".", "\\.")}`;
  if (state.token) div.textContent = `#${row.seq ?? ""} ${type}: ${JSON.stringify(payload)}`;
  else div.textContent = `#${row.seq ?? ""} ${type}: ${JSON.stringify(payload)}`;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

async function streamEventsWithAuth(runId, log) {
  if (!log) return;
  const controller = new AbortController();
  state.currentRunSource = { close: () => controller.abort() };
  try {
    const response = await fetch(`/api/v1/runs/${encodeURIComponent(runId)}/events`, {
      headers: authHeaders({ Accept: "text/event-stream" }),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index = buffer.indexOf("\n\n");
      while (index >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const dataLines = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart());
        if (dataLines.length) {
          try {
            const row = JSON.parse(dataLines.join("\n"));
            appendRunEvent(row, log);
          } catch {
            // ignore malformed frame
          }
        }
        index = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) {
      // stream aborted on purpose or network closed; refresh status separately
    }
  } finally {
    if (state.currentRunSource?.close === controller.abort) state.currentRunSource = null;
    const current = await api(`/api/v1/runs/${encodeURIComponent(runId)}`).catch(() => null);
    if (current && state.currentRunId === runId) {
      const statusEl = document.querySelector("#run-view .badge");
      if (statusEl) statusEl.textContent = current.run.status;
      await loadRuns();
    }
  }
}

// --------------------------------------------------------------- audit
async function loadAudit() {
  const payload = await api("/api/v1/audit?limit=100");
  const list = $("#audit-list");
  const events = payload.events || [];
  if (events.length === 0) {
    list.innerHTML = `<p class="muted">暂无审计事件</p>`;
    return;
  }
  list.innerHTML = events
    .map(
      (event) => `
      <div class="item">
        <div class="title"><span>${esc(event.action)}</span><span class="badge ${esc(event.outcome)}">${esc(event.outcome)}</span></div>
        <div class="meta">${esc(event.at)} · ${esc(event.actor)} · ${esc(event.targetType || "")} ${esc(event.targetId || "")}</div>
        ${event.detail ? `<div class="meta">${esc(JSON.stringify(event.detail))}</div>` : ""}
      </div>`,
    )
    .join("");
}

// ---------------------------------------------------------------- init
function init() {
  $("#api-token").value = state.token;
  $("#save-token").addEventListener("click", () => {
    state.token = $("#api-token").value.trim();
    localStorage.setItem("agenthub_token", state.token);
    toast("Token 已保存到本机浏览器");
  });
  $$("#tabs .tab").forEach((button) => button.addEventListener("click", () => switchTab(button.dataset.tab)));
  $("#package-search").addEventListener("input", () => loadPackages().catch(showError));
  $("#package-refresh").addEventListener("click", () => loadPackages().catch(showError));
  $$("#search-suggestions [data-query]").forEach((button) =>
    button.addEventListener("click", () => {
      $("#package-search").value = button.dataset.query || "";
      loadPackages().catch(showError);
    }),
  );
  $("#import-upload").addEventListener("click", uploadImport);
  $("#connection-form").addEventListener("submit", createConnection);
  $("#run-form").addEventListener("submit", createRun);
  $("#run-purpose").addEventListener("change", toggleRunFields);
  $("#suite-create").addEventListener("click", createTestSuite);
  $("#audit-refresh").addEventListener("click", () => loadAudit().catch(showError));
  loadPackages().catch(showError);
}

init();
