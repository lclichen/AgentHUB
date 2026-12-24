const state = {
  user: null,
  authConfig: { authDisabled: false, platformConfigured: false, registerMode: "off", platformPublicUrl: "", providers: [] },
  capabilities: { apkg: { available: false, error: "尚未加载" } },
  publishOptions: {
    packageType: "plain",
    harden: false,
    pythonBytecode: false,
    compilePython: false,
    stripPythonDocstrings: false,
    watermarkMd: false,
    expiresAt: "",
    maxImports: "",
  },
  categories: [],
  route: { path: "/", parts: [], params: new URLSearchParams() },
  publishPreview: null,
  workspaceTab: "imports",
  workspaceConnections: [],
  workspaceImports: [],
  workspaceRuns: [],
  currentRunId: null,
  eventSource: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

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
  if (!el) return;
  el.textContent = message;
  el.className = `toast${isError ? " error" : ""}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => el.classList.add("hidden"), 4200);
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body = options.body;
  if (body !== undefined && typeof body !== "string" && !(body instanceof Blob) && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const response = await fetch(path, { ...options, headers, body, credentials: "same-origin" });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = text;
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object"
        ? payload.error || payload.message || JSON.stringify(payload)
        : String(payload || response.statusText);
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function showError(error) {
  const details = error?.payload?.details;
  let detailText = "";
  if (details && typeof details === "object" && Array.isArray(details.issues)) {
    detailText = "\n" + details.issues.slice(0, 3).map((issue) => `${issue.code}: ${issue.message}`).join("\n");
  }
  toast(`${error?.message || String(error)}${detailText}`, true);
}

function formatDate(value) {
  if (!value) return "-";
  try {
    return new Date(value).toLocaleDateString("zh-CN", { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return String(value).slice(0, 10);
  }
}

async function copyText(text, message = "已复制") {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand("copy");
      toast(message);
    } catch {
      toast("复制失败，请手动复制", true);
    }
    area.remove();
  }
}

async function downloadPackage(name, version, packageType = "plain") {
  const response = await fetch(
    `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(version)}/export`,
    { credentials: "same-origin" },
  );
  if (!response.ok) {
    let message = `下载失败（HTTP ${response.status}）`;
    try {
      const data = await response.json();
      message = data.error || message;
    } catch {
      // ignore
    }
    throw new Error(message);
  }
  const blob = await response.blob();
  const disposition = response.headers.get("content-disposition") || "";
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const filename = match ? match[1] : `${name}-${version}${packageType === "apkg" ? ".apkg" : ".zip"}`;
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ---------------------------------------------------------------- modals

function showModal(html, wide = false) {
  const root = $("#modal-root");
  root.innerHTML = `<div class="modal-backdrop" data-backdrop><div class="modal${wide ? " wide" : ""}" role="dialog" aria-modal="true">${html}</div></div>`;
  $$("[data-close]", root).forEach((button) => button.addEventListener("click", closeModal));
  const backdrop = $("[data-backdrop]", root);
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) closeModal();
  });
  return root;
}

function closeModal() {
  $("#modal-root").innerHTML = "";
}

// ------------------------------------------------------------ markdown

function renderInline(escapedText) {
  let text = escapedText;
  text = text.replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`);
  text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, href) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  return text;
}

function renderMarkdown(source) {
  const input = String(source || "").replace(/\r\n/g, "\n");
  const codeBlocks = [];
  const withPlaceholders = input.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    const index = codeBlocks.length;
    codeBlocks.push(code.replace(/\s+$/, ""));
    return `\u0000CODE${index}\u0000`;
  });
  const lines = esc(withPlaceholders).split("\n");
  const out = [];
  let paragraph = [];
  let listType = null;
  let listItems = [];
  let quoteLines = [];

  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    out.push(`<p>${paragraph.map(renderInline).join("<br/>")}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (listItems.length === 0) return;
    out.push(`<${listType}>${listItems.map((item) => `<li>${renderInline(item)}</li>`).join("")}</${listType}>`);
    listItems = [];
    listType = null;
  };
  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    out.push(`<blockquote>${quoteLines.map(renderInline).join("<br/>")}</blockquote>`);
    quoteLines = [];
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, "");
    const codeMatch = /^\u0000CODE(\d+)\u0000$/.exec(line);
    if (codeMatch) {
      flushAll();
      out.push(`<pre><code>${esc(codeBlocks[Number(codeMatch[1])] || "")}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flushAll();
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(line.trim())) {
      flushAll();
      out.push("<hr/>");
      continue;
    }
    const quote = /^&gt;\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      flushList();
      quoteLines.push(quote[1]);
      continue;
    }
    if (quoteLines.length > 0) flushQuote();
    const unordered = /^[-*+]\s+(.*)$/.exec(line.trim());
    const ordered = /^\d+[.)]\s+(.*)$/.exec(line.trim());
    if (unordered || ordered) {
      flushParagraph();
      flushQuote();
      const type = unordered ? "ul" : "ol";
      if (listType && listType !== type) flushList();
      listType = type;
      listItems.push((unordered ? unordered[1] : ordered[1]));
      continue;
    }
    if (listItems.length > 0) flushList();
    paragraph.push(line);
  }
  flushAll();
  let html = out.join("\n");
  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, index) => `<pre><code>${esc(codeBlocks[Number(index)] || "")}</code></pre>`);
  return html;
}

// --------------------------------------------------------------- header

function renderHeaderNav() {
  const path = state.route.path;
  const active = path === "/" ? "home" : path.startsWith("/packages") || path.startsWith("/p/") ? "packages" : path.startsWith("/publish") ? "publish" : path.startsWith("/me") ? "me" : path.startsWith("/workspace") ? "workspace" : "";
  $$(".main-nav a").forEach((link) => link.classList.toggle("active", link.dataset.nav === active));
  const isAdmin = state.user?.role === "admin";
  $("#nav-workspace")?.classList.toggle("hidden", !isAdmin);
  $("#footer-workspace")?.classList.toggle("hidden", !isAdmin);
}

function renderAuthArea() {
  const area = $("#auth-area");
  if (!area) return;
  if (!state.user) {
    area.innerHTML = `<a class="btn btn-primary btn-sm" href="#/login">登录</a>`;
    return;
  }
  const initial = (state.user.username || "U").slice(0, 1).toUpperCase();
  area.innerHTML = `
    <a class="btn btn-primary btn-sm" href="#/publish">发布 Agent</a>
    <a class="user-chip" href="#/me" title="个人中心">
      <span class="user-avatar">${esc(initial)}</span>
      <span class="user-name">${esc(state.user.username)}</span>
      ${state.user.role === "admin" ? `<span class="admin-chip">管理员</span>` : ""}
    </a>
    <button class="btn btn-ghost btn-sm" id="logout-btn" type="button">退出</button>
  `;
  $("#logout-btn")?.addEventListener("click", async () => {
    try {
      await api("/api/v1/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    state.user = null;
    renderAuthArea();
    renderHeaderNav();
    toast("已退出登录");
    navigate("#/");
  });
}

async function loadAuth() {
  const [me, config, capabilities] = await Promise.all([
    api("/api/v1/auth/me").catch(() => ({ authenticated: false, user: null })),
    api("/api/v1/auth/config").catch(() => state.authConfig),
    api("/api/v1/capabilities").catch(() => state.capabilities),
  ]);
  state.user = me?.user || null;
  state.authConfig = config || state.authConfig;
  if (capabilities?.apkg) state.capabilities = capabilities;
  renderAuthArea();
  renderHeaderNav();
}

function navigate(hash) {
  if (location.hash === hash) {
    void route();
  } else {
    location.hash = hash;
  }
}

function currentPathWithQuery() {
  return location.hash.replace(/^#/, "") || "/";
}

// -------------------------------------------------------------- home

function ownerLabel(pkg) {
  return pkg.official ? "AgentHUB" : pkg.ownerName || pkg.ownerUsername || "AgentHUB";
}

function packageCard(pkg) {
  const icon = pkg.icon || "📦";
  const cat = pkg.category || "productivity";
  const tags = (pkg.tags || []).slice(0, 4);
  return `
    <a class="pkg-card${pkg.featured ? " featured" : ""}" href="#/p/${encodeURIComponent(pkg.name)}">
      ${pkg.featured ? `<span class="pkg-featured-mark">官方精选</span>` : ""}
      <div class="pkg-top">
        <span class="pkg-icon cat-${esc(cat)}">${esc(icon)}</span>
        <div class="pkg-title-wrap">
          <h3 class="pkg-title">${esc(pkg.title)}</h3>
          <div class="pkg-author">
            <span>${esc(ownerLabel(pkg))}</span>
            ${pkg.official ? `<span class="official-badge">官方</span>` : ""}
            ${pkg.reviewed ? `<span class="reviewed-badge">✓ 官方已审核</span>` : ""}
            <span class="category-badge">${esc(pkg.categoryName || "效率通用")}</span>
          </div>
        </div>
      </div>
      <p class="pkg-desc">${esc(pkg.description || "这个 Agent 还没有填写简介。")}</p>
      <div class="pkg-tags">${tags.map((tag) => `<span class="tag">#${esc(tag)}</span>`).join("")}</div>
      <div class="pkg-footer">
        <div class="pkg-stats">
          <span class="stat" title="下载">↓ ${Number(pkg.downloads || 0)}</span>
          <span class="stat" title="安装">⇩ ${Number(pkg.installs || 0)}</span>
          <span class="stat" title="喜欢">♥ ${Number(pkg.likes || 0)}</span>
        </div>
        <span class="pkg-version">v${esc(pkg.latestVersion || "1.0.0")}</span>
      </div>
    </a>`;
}

function renderCardGrid(items, emptyText = "暂无配置包") {
  if (!items.length) {
    return `<div class="empty-state"><strong>${esc(emptyText)}</strong><span>换个关键词或分类试试。</span></div>`;
  }
  return items.map(packageCard).join("");
}

async function renderHome() {
  const view = $("#view");
  view.innerHTML = `<div class="loading-block"><span class="spinner"></span> 正在加载 Agent 广场…</div>`;
  const [recommendedPayload, newestPayload, categoryPayload, reviewedPayload] = await Promise.all([
    api("/api/v1/packages?status=published&sort=recommended"),
    api("/api/v1/packages?status=published&sort=new"),
    api("/api/v1/categories").catch(() => ({ categories: state.categories, total: 0 })),
    api("/api/v1/reviewed/packages?limit=4&sort=recommended").catch(() => ({ items: [] })),
  ]);
  const all = recommendedPayload.packages || [];
  const newest = newestPayload.packages || [];
  const reviewedItems = reviewedPayload.items || [];
  state.categories = categoryPayload.categories || state.categories;
  const featured = all.filter((pkg) => pkg.featured).slice(0, 3);
  const spotlight = (featured.length ? featured : all).slice(0, 3);

  const heroCards = spotlight
    .map((pkg, index) => {
      const cls = `c${index + 1}`;
      return `
        <a class="hero-card ${cls}" href="#/p/${encodeURIComponent(pkg.name)}">
          <div class="hero-card-top">
            <span class="pkg-icon cat-${esc(pkg.category || "productivity")}" style="width:38px;height:38px;border-radius:11px;font-size:19px">${esc(pkg.icon || "📦")}</span>
            <div>
              <div class="hero-card-title">${esc(pkg.title)}</div>
              <div class="hero-card-sub">${esc(ownerLabel(pkg))} · ${esc(pkg.categoryName || "效率通用")}${pkg.reviewed ? " · ✓ 官方已审核" : ""}</div>
            </div>
          </div>
          <p>${esc(pkg.description || "")}</p>
          <div class="hero-card-tags">${(pkg.tags || []).slice(0, 3).map((tag) => `<span class="tag">#${esc(tag)}</span>`).join("")}</div>
        </a>`;
    })
    .join("");

  view.innerHTML = `
    <section class="hero">
      <div class="hero-inner">
        <div class="hero-copy">
          <span class="eyebrow"><span class="dot"></span> Agent 配置包社区</span>
          <h1>发现让 AI 更懂你工作的<br/><em>Agent 配置包</em></h1>
          <p class="hero-desc">下载并安装经过校验的专家 Agent：PPT、Excel、Word、PDF、Web 测试、技能创作…… 把自己的常用配置分享给更多用户。</p>
          <form class="hero-search" id="hero-search-form">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input id="hero-search-input" type="search" placeholder="搜索 PPT、Excel、PDF、Web 测试、配置包检查…" autocomplete="off" />
            <button class="btn btn-primary btn-lg" type="submit">搜索</button>
          </form>
          <div class="hero-chips">
            <span>热门搜索：</span>
            ${["PPT", "Excel", "PDF", "Web 测试", "配置包检查", "技能设计"]
              .map((word) => `<button class="chip" type="button" data-hot="${esc(word)}">${esc(word)}</button>`)
              .join("")}
          </div>
          <div class="hero-actions">
            <a class="btn btn-white btn-lg" href="#/packages">浏览全部 Agent →</a>
            <a class="btn btn-glass btn-lg" href="#/publish">发布我的 Agent</a>
          </div>
          <div class="hero-stats">
            <div class="hero-stat"><strong>${all.length}</strong><span>个 Agent 配置包</span></div>
            <div class="hero-stat"><strong>${state.categories.length || 5}</strong><span>大应用分类</span></div>
            <div class="hero-stat"><strong>1 键</strong><span>下载与安装</span></div>
          </div>
        </div>
        <div class="hero-visual">
          <div class="hero-glow"></div>
          ${heroCards}
        </div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h2>Agents包 · 精选推荐</h2><p>一个Agents包，完成一类工作。由官方精选并持续维护。</p></div>
        <a class="section-link" href="#/packages">查看全部 →</a>
      </div>
      <div class="grid feature-grid">${renderCardGrid(spotlight, "还没有精选 Agent")}</div>
    </section>

    ${reviewedItems.length ? `<section class="section">
      <div class="section-head">
        <div><h2>✓ 官方已审核 · 可直接安装</h2><p>经过 AgentHUB 管理员审核的版本，可在 pi-web 中直接安装或更新，无需管理员先上传模板库。</p></div>
        <a class="section-link" href="#/packages?reviewed=1">查看全部已审核 →</a>
      </div>
      <div class="grid card-grid">${renderCardGrid(reviewedItems, "暂无已审核 Agent")}</div>
    </section>` : ""}

    <section class="section">
      <div class="section-head">
        <div><h2>按分类发现</h2><p>从你的工作场景出发，找到趁手的 Agent。</p></div>
        <a class="section-link" href="#/packages">全部分类 →</a>
      </div>
      <div class="category-grid">
        ${(state.categories.length ? state.categories : [{ id: "", name: "全部", icon: "📦", count: all.length }])
          .map(
            (category) => `
          <a class="category-card" href="#/packages${category.id ? `?category=${encodeURIComponent(category.id)}` : ""}">
            <span class="category-icon">${esc(category.icon || "📦")}</span>
            <div><strong>${esc(category.name)}</strong><span>${esc(category.description || "浏览分类")}</span></div>
            <span class="cat-count">${category.count ?? 0}</span>
          </a>`,
          )
          .join("")}
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h2>最新上架</h2><p>看看大家最近分享了哪些好用的 Agent。</p></div>
        <a class="section-link" href="#/packages?sort=new">查看更多 →</a>
      </div>
      <div class="grid card-grid">${renderCardGrid(newest.slice(0, 6), "还没有新上架的 Agent")}</div>
    </section>

    <section class="publish-banner">
      <div class="publish-banner-inner">
        <div>
          <h2>把你的 Agent 配置分享给更多人</h2>
          <p>上传 zip 配置包，自动校验结构与安全规则；发布后其他人可以直接下载、安装和使用。</p>
        </div>
        <a class="btn btn-white btn-lg" href="#/publish">发布个人 Agent →</a>
      </div>
    </section>
  `;

  $("#hero-search-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const q = $("#hero-search-input").value.trim();
    navigate(q ? `#/packages?q=${encodeURIComponent(q)}` : "#/packages");
  });
  $$("[data-hot]", view).forEach((button) =>
    button.addEventListener("click", () => navigate(`#/packages?q=${encodeURIComponent(button.dataset.hot)}`)),
  );
}

// ----------------------------------------------------------- packages

function listHref(params, patch) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null || value === "") next.delete(key);
    else next.set(key, value);
  }
  const query = next.toString();
  return `#/packages${query ? `?${query}` : ""}`;
}

async function loadPackages(params) {
  const view = $("#view");
  const q = params.get("q") || "";
  const category = params.get("category") || "";
  const reviewed = params.get("reviewed") === "1";
  const sort = params.get("sort") || "recommended";
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  if (category) query.set("category", category);
  if (reviewed) query.set("reviewed", "1");
  query.set("sort", sort);
  query.set("status", "published");
  query.set("limit", "100");
  const payload = await api(`/api/v1/search?${query.toString()}`);
  const items = payload.items || [];
  const cats = state.categories || [];
  view.innerHTML = `
    <div class="page-wrap">
      <div class="page-head">
        <div>
          <h1>${q ? `“${esc(q)}” 的搜索结果` : "全部 Agents包"}</h1>
          <p>共 ${payload.total ?? items.length} 个配置包 · 点击卡片查看详情、下载与安装</p>
        </div>
        <a class="btn btn-primary" href="#/publish">+ 发布 Agent</a>
      </div>
      <div class="filter-bar">
        <div class="filter-pills">
          <a class="pill${category ? "" : " active"}" href="${listHref(params, { category: "" })}">全部</a>
          <a class="pill${reviewed ? " active" : ""}" href="${listHref(params, { reviewed: reviewed ? "" : "1" })}">✓ 官方已审核</a>
          ${cats
            .map(
              (cat) =>
                `<a class="pill${category === cat.id ? " active" : ""}" href="${listHref(params, { category: cat.id })}">${esc(cat.icon || "")} ${esc(cat.name)}</a>`,
            )
            .join("")}
        </div>
        <div class="list-controls">
          <div class="search-input">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
            <input id="packages-search" type="search" value="${esc(q)}" placeholder="搜索名称、用途、标签…" />
          </div>
          <select id="packages-sort" aria-label="排序">
            <option value="recommended"${sort === "recommended" ? " selected" : ""}>综合推荐</option>
            <option value="new"${sort === "new" ? " selected" : ""}>最新发布</option>
            <option value="downloads"${sort === "downloads" ? " selected" : ""}>下载最多</option>
            <option value="likes"${sort === "likes" ? " selected" : ""}>最多喜欢</option>
          </select>
        </div>
      </div>
      <div class="grid card-grid">${renderCardGrid(items, q ? "没有找到匹配的 Agent" : "暂无已发布的 Agent")}</div>
    </div>
  `;
  const searchInput = $("#packages-search");
  searchInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      navigate(listHref(params, { q: searchInput.value.trim() }));
    }
  });
  $("#packages-sort")?.addEventListener("change", (event) => {
    navigate(listHref(params, { sort: event.target.value }));
  });
}

// ------------------------------------------------------------- detail

function categoryOptions(selected) {
  return (state.categories.length
    ? state.categories
    : [{ id: "office", name: "办公效率" }, { id: "dev", name: "开发与配置" }, { id: "testing", name: "测试与质检" }, { id: "content", name: "内容创作" }, { id: "productivity", name: "效率通用" }]
  )
    .map((cat) => `<option value="${esc(cat.id)}"${selected === cat.id ? " selected" : ""}>${esc(cat.icon || "")} ${esc(cat.name)}</option>`)
    .join("");
}

function openMetaEditor(pkg) {
  const root = showModal(
    `
    <div class="modal-head"><h2>编辑 Agent 展示信息</h2><button class="modal-close" data-close type="button">×</button></div>
    <form id="meta-form" class="form-grid">
      <div class="form-grid two">
        <div class="field-wrap">
          <label>图标（Emoji）</label>
          <input name="icon" type="text" maxlength="16" value="${esc(pkg.icon || "📦")}" />
          <div class="emoji-pick">${["📽️", "📊", "📝", "📄", "🧩", "🧪", "🛡️", "🚀", "🤖", "📦", "✨", "🧠"].map((emoji) => `<button type="button" data-emoji="${emoji}">${emoji}</button>`).join("")}</div>
        </div>
        <div class="field-wrap">
          <label>分类</label>
          <select name="category">${categoryOptions(pkg.category)}</select>
        </div>
      </div>
      <div class="field-wrap"><label>标题</label><input name="title" type="text" required maxlength="200" value="${esc(pkg.title || "")}" /></div>
      <div class="field-wrap"><label>简介</label><textarea name="description" rows="4" maxlength="5000">${esc(pkg.description || "")}</textarea></div>
      <div class="field-wrap"><label>标签（逗号分隔）</label><input name="tags" type="text" value="${esc((pkg.tags || []).join(", "))}" /><span class="field-hint">最多 20 个标签，用逗号分隔</span></div>
      <div id="meta-error" class="form-error hidden"></div>
      <div class="modal-actions">
        <button class="btn" type="button" data-close>取消</button>
        <button class="btn btn-primary" type="submit">保存修改</button>
      </div>
    </form>
    `,
    true,
  );
  $$("[data-emoji]", root).forEach((button) =>
    button.addEventListener("click", () => {
      root.querySelector('input[name="icon"]').value = button.dataset.emoji;
    }),
  );
  $("#meta-form", root).addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/api/v1/packages/${encodeURIComponent(pkg.name)}/meta`, {
        method: "PATCH",
        body: {
          icon: form.get("icon"),
          title: form.get("title"),
          description: form.get("description"),
          category: form.get("category"),
          tags: form.get("tags"),
        },
      });
      closeModal();
      toast("展示信息已更新");
      await route();
    } catch (error) {
      const box = $("#meta-error", root);
      box.textContent = error.message;
      box.classList.remove("hidden");
    }
  });
}

async function renderDetail(name, params) {
  const view = $("#view");
  view.innerHTML = `<div class="loading-block"><span class="spinner"></span> 正在加载配置包…</div>`;
  const payload = await api(`/api/v1/packages/${encodeURIComponent(name)}`);
  const pkg = payload.package;
  const versions = payload.versions || [];
  const requestedVersion = params.get("version");
  const latest = versions[versions.length - 1];
  const selectedVersion = (requestedVersion && versions.find((v) => v.version === requestedVersion)) || latest;
  if (!selectedVersion) throw new Error("该配置包没有可用版本");
  const detail = await api(
    `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(selectedVersion.version)}`,
  );
  const isEncrypted = selectedVersion.packageType === "apkg";
  let readme = "";
  for (const candidate of isEncrypted ? [] : ["readme.md", "AGENTS.md"]) {
    try {
      const file = await api(
        `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(selectedVersion.version)}/files/${candidate}`,
      );
      if (file.content) {
        readme = file.content;
        break;
      }
    } catch {
      // try next
    }
  }
  const isOwner = Boolean(pkg.isOwner || state.user?.role === "admin");
  const skills = pkg.skills || [];
  const prompts = pkg.prompts || [];
  const files = isEncrypted ? [] : detail.files || [];
  const validation = detail.validation;
  const isReviewed = Boolean(detail.version?.reviewed ?? selectedVersion.reviewed);

  view.innerHTML = `
    <div class="page-wrap">
      <div class="breadcrumb">
        <a href="#/">发现</a><span>/</span>
        <a href="#/packages?category=${encodeURIComponent(pkg.category || "")}">${esc(pkg.categoryName || "分类")}</a><span>/</span>
        <span>${esc(pkg.title)}</span>
      </div>
      <div class="detail-layout">
        <div class="detail-main">
          <div class="detail-hero">
            <div class="detail-hero-top">
              <span class="detail-icon cat-${esc(pkg.category || "productivity")}">${esc(pkg.icon || "📦")}</span>
              <div class="detail-head-info">
                <h1 class="detail-title"><span class="detail-title-text">${esc(pkg.title)}</span>${pkg.official || isReviewed ? `<span class="detail-title-badges">${pkg.official ? `<span class="official-badge">官方</span>` : ""}${isReviewed ? `<span class="reviewed-badge">✓ 官方已审核</span>` : ""}</span>` : ""}</h1>
                <div class="detail-meta-row">
                  <span class="category-badge">${esc(pkg.categoryName || "效率通用")}</span>
                  <span class="tag">v${esc(selectedVersion.version)}</span>
                  ${isEncrypted ? `<span class="tag">🔒 加密 APKG</span>` : `<span class="tag">明文 ZIP</span>`}
                  ${isReviewed ? `<span class="tag">✓ 当前版本已审核</span>` : `<span class="tag">当前版本未审核</span>`}
                  <span class="muted small">由 ${esc(ownerLabel(pkg))} 分享 · ${formatDate(pkg.updatedAt)} 更新</span>
                </div>
                <p class="detail-desc">${esc(pkg.description || "")}</p>
                <div class="pkg-tags">${(pkg.tags || []).map((tag) => `<span class="tag">#${esc(tag)}</span>`).join("")}</div>
                <div class="detail-stats">
                  <span>↓ ${Number(pkg.downloads || 0)} 次下载</span>
                  <span>⇩ ${Number(pkg.installs || 0)} 次安装</span>
                  <span>♥ ${Number(pkg.likes || 0)} 人喜欢</span>
                </div>
              </div>
            </div>
            <div class="detail-actions">
              <button id="btn-download" class="btn btn-primary btn-lg" type="button">${isEncrypted ? "下载加密包 .apkg" : "下载配置包 zip"}</button>
              <button id="btn-install" class="btn btn-lg" type="button">一键安装指引</button>
              <button id="btn-like" class="btn btn-lg${pkg.liked ? " btn-soft" : ""}" type="button">${pkg.liked ? "♥ 已喜欢" : "♡ 喜欢"} · ${Number(pkg.likes || 0)}</button>
              <button id="btn-share" class="btn btn-ghost btn-lg" type="button">复制分享链接</button>
              ${isOwner ? `<button id="btn-edit-meta" class="btn btn-ghost" type="button">编辑信息</button><a class="btn btn-ghost" href="#/publish">发布新版本</a>` : ""}
            </div>
          </div>

          <section class="panel">
            <div class="panel-head"><h2 class="panel-title">详细介绍</h2><span class="badge ${validation?.ok ? "published" : "deprecated"}">${validation?.ok ? "校验通过" : "有待处理问题"}</span></div>
            <div class="markdown-body">${readme ? renderMarkdown(readme) : `<p>${esc(pkg.description || "该配置包暂无 README。")}</p>`}</div>
          </section>

          <section class="panel">
            <h2 class="panel-title">包含的能力</h2>
            <div style="margin-top:10px">
              <div class="muted small" style="margin-bottom:6px">技能（Skills）</div>
              <div class="skill-chips">${skills.length ? skills.map((skill) => `<span class="skill-chip">${esc(skill)}</span>`).join("") : `<span class="muted">未声明技能目录（可能包含指令、提示词或扩展）</span>`}</div>
            </div>
            ${prompts.length ? `<div style="margin-top:16px"><div class="muted small" style="margin-bottom:6px">推荐提示</div><div class="prompt-list">${prompts.map((prompt) => `<button class="prompt-item" type="button" data-prompt="${esc(prompt)}">“${esc(prompt)}”</button>`).join("")}</div></div>` : ""}
          </section>

          ${isEncrypted ? `<section class="panel">
            <div class="panel-head"><h2 class="panel-title">加密包内容</h2><span class="tag">🔒 APKG</span></div>
            <div class="issue info">这是加密 APKG 配置包：AgentHUB 只保存密文信封与明文头元数据，不保存、不预览、不导出明文包内容。下载得到的是 <code>.apkg</code> 文件，由 pi-web 在导入时校验许可有效期/次数并解密。</div>
            ${detail.apkg ? `<div class="info-list" style="margin-top:12px">
              <div class="info-row"><span>打包方式</span><span>${detail.apkg.mode === "uploaded" ? "上传加密包" : "服务端加密打包"}</span></div>
              <div class="info-row"><span>接收方指纹</span><span><code>${esc(detail.apkg.recipient || detail.apkg.header?.recipient || "-")}</code></span></div>
              <div class="info-row"><span>许可</span><span>${detail.apkg.license?.expiresAt ? `有效期至 ${esc(String(detail.apkg.license.expiresAt).slice(0, 10))}` : "无有效期限制"}${detail.apkg.license?.maxImports ? ` · 最多导入 ${esc(detail.apkg.license.maxImports)} 次` : ""}</span></div>
              <div class="info-row"><span>文件大小</span><span>${esc(detail.apkg.bytes || "-")} 字节</span></div>
            </div>` : ""}
          </section>` : `<section class="panel">
            <div class="panel-head"><h2 class="panel-title">文件清单</h2><span class="muted small">${files.length} 个文件</span></div>
            <div class="file-list">
              ${files
                .slice(0, 60)
                .map(
                  (file) => `
                <details class="file-item" data-file="${esc(file)}">
                  <summary>${esc(file)}</summary>
                  <pre class="file-content">点击展开加载内容…</pre>
                </details>`,
                )
                .join("")}
              ${files.length > 60 ? `<div class="muted small">仅展示前 60 个文件，完整文件请下载 zip 查看。</div>` : ""}
            </div>
          </section>`}

          ${validation && !validation.ok ? `<section class="panel"><h2 class="panel-title">校验问题</h2><div class="issue-list">${validation.issues.filter((i) => i.severity === "error").map((issue) => `<div class="issue error"><b>${esc(issue.code)}</b> ${esc(issue.message)}</div>`).join("")}</div></section>` : ""}
        </div>

        <aside class="detail-side">
          <div class="side-card">
            <h3>安装使用</h3>
            ${isReviewed ? `<div class="issue info" style="margin:0 0 10px">当前版本已通过官方审核：可在 pi-web 中直接安装或更新（仍需项目信任确认，并经过 pi-web 导入校验）。</div>` : ""}
            <ol class="install-steps">
              ${isEncrypted
                ? `<li>点击「下载加密包 .apkg」保存文件（仅密文包，不提供明文导出）。</li><li>打开 pi-web → 设置 → Agents 管理 → 上传模板，选择 .apkg 文件。</li><li>在项目菜单「套用配置模板…」或新建项目时选择它；导入受许可约束。</li>`
                : `<li>点击「下载配置包 zip」保存文件。</li><li>打开 pi-web → 设置 → Agents 管理 → 上传模板。</li><li>在项目菜单「套用配置模板…」或新建项目时选择它。</li>`}
            </ol>
            <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" id="side-download" type="button">${isEncrypted ? "下载 .apkg" : "下载 zip"}</button>
              <button class="btn btn-sm" id="side-install" type="button">安装指引</button>
            </div>
          </div>
          <div class="side-card">
            <h3>基本信息</h3>
            <div class="info-list">
              <div class="info-row"><span>作者</span><span>${esc(ownerLabel(pkg))}${pkg.official ? " · 官方" : ""}</span></div>
              <div class="info-row"><span>分类</span><span>${esc(pkg.categoryName || "效率通用")}</span></div>
              <div class="info-row"><span>包名</span><span><code>${esc(pkg.name)}</code></span></div>
              <div class="info-row"><span>包类型</span><span>${isEncrypted ? "🔒 加密 APKG" : "明文 ZIP"}</span></div>
              <div class="info-row"><span>审核状态</span><span>${isReviewed ? `✓ 官方已审核${detail.version?.reviewedAt ? `（${formatDate(detail.version.reviewedAt)}）` : ""}` : "最新发布版本未审核"}</span></div>
              <div class="info-row"><span>最新版本</span><span>${esc(latest?.version || "-")}</span></div>
              <div class="info-row"><span>更新时间</span><span>${formatDate(pkg.updatedAt)}</span></div>
              ${pkg.source?.uri ? `<div class="info-row"><span>来源</span><span>${esc(pkg.source.uri)}</span></div>` : ""}
            </div>
          </div>
          <div class="side-card">
            <h3>版本历史（${versions.length}）</h3>
            <div class="version-list">
              ${versions
                .slice()
                .reverse()
                .map(
                  (version) => `
                <a class="version-row${version.version === selectedVersion.version ? " current" : ""}" href="#/p/${encodeURIComponent(name)}?version=${encodeURIComponent(version.version)}">
                  <span><b>v${esc(version.version)}</b>${version.reviewed ? ` <span class="reviewed-badge small">✓ 已审核</span>` : ""}</span>
                  <span class="badge ${esc(version.status)}">${esc(version.status)}</span>
                </a>`,
                )
                .join("")}
            </div>
          </div>
          ${isOwner ? `<div class="side-card"><h3>管理</h3><div style="display:flex;flex-direction:column;gap:8px"><button id="side-edit-meta" class="btn" type="button">编辑展示信息</button><a class="btn" href="#/publish">上传新版本</a></div></div>` : ""}
        </aside>
      </div>
    </div>
  `;

  const doDownload = async () => {
    try {
      await downloadPackage(name, selectedVersion.version, selectedVersion.packageType);
      toast(isEncrypted ? "已开始下载加密包 .apkg" : "已开始下载配置包");
      await renderDetail(name, params);
    } catch (error) {
      showError(error);
    }
  };
  const openInstall = async () => {
    if (!state.user) {
      toast("请先登录后再安装");
      navigate(`#/login?next=${encodeURIComponent(currentPathWithQuery())}`);
      return;
    }
    try {
      const result = await api(
        `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(selectedVersion.version)}/install`,
        { method: "POST" },
      );
      showModal(`
        <div class="modal-head"><h2>安装 ${esc(pkg.title)}</h2><button class="modal-close" data-close type="button">×</button></div>
        <p class="muted" style="margin-top:0">已记录安装次数。按下面步骤把配置包安装到你的 pi-web：</p>
        <ol class="install-steps">${(result.steps || []).map((step) => `<li>${esc(step)}</li>`).join("")}</ol>
        <div class="modal-actions">
          <button class="btn" data-close type="button">关闭</button>
          <button class="btn btn-primary" id="modal-download" type="button">${isEncrypted ? "下载 .apkg" : "下载 zip"}</button>
        </div>
      `);
      $("#modal-download")?.addEventListener("click", async () => {
        closeModal();
        await downloadPackage(name, selectedVersion.version, selectedVersion.packageType);
        await renderDetail(name, params);
      });
      await renderDetail(name, params);
    } catch (error) {
      showError(error);
    }
  };
  $("#btn-download")?.addEventListener("click", doDownload);
  $("#side-download")?.addEventListener("click", doDownload);
  $("#btn-install")?.addEventListener("click", openInstall);
  $("#side-install")?.addEventListener("click", openInstall);
  $("#btn-like")?.addEventListener("click", async () => {
    if (!state.user) {
      navigate(`#/login?next=${encodeURIComponent(currentPathWithQuery())}`);
      return;
    }
    try {
      const result = await api(`/api/v1/packages/${encodeURIComponent(name)}/like`, { method: "POST" });
      toast(result.liked ? "已加入喜欢" : "已取消喜欢");
      await renderDetail(name, params);
    } catch (error) {
      showError(error);
    }
  });
  $("#btn-share")?.addEventListener("click", () => copyText(location.href, "分享链接已复制"));
  $("#btn-edit-meta")?.addEventListener("click", () => openMetaEditor(pkg));
  $("#side-edit-meta")?.addEventListener("click", () => openMetaEditor(pkg));
  $$(".prompt-item", view).forEach((button) =>
    button.addEventListener("click", () => copyText(button.dataset.prompt || "", "推荐提示已复制")),
  );
  $$(".file-item", view).forEach((details) =>
    details.addEventListener("toggle", async () => {
      if (!details.open || details.dataset.loaded === "1") return;
      const file = details.dataset.file;
      const pre = details.querySelector(".file-content");
      pre.textContent = "加载中…";
      try {
        const payload = await api(
          `/api/v1/packages/${encodeURIComponent(name)}/versions/${encodeURIComponent(selectedVersion.version)}/files/${file.split("/").map(encodeURIComponent).join("/")}`,
        );
        pre.textContent = payload.content !== undefined ? payload.content : `[binary ${payload.size} bytes base64]\n${payload.base64}`;
        details.dataset.loaded = "1";
      } catch (error) {
        pre.textContent = `加载失败：${error.message}`;
      }
    }),
  );
}

// ------------------------------------------------------------ publish

async function renderPublish(params) {
  const view = $("#view");
  if (!state.user) {
    view.innerHTML = `
      <div class="login-prompt">
        <div class="big-icon">📦</div>
        <h2>登录后发布你的 Agent</h2>
        <p>使用 Agent 平台账号登录后，即可上传并分享自己的配置包；发布前会自动校验包结构。</p>
        <a class="btn btn-primary btn-lg" href="#/login?next=%2Fpublish">去登录</a>
      </div>`;
    return;
  }
  const preview = state.publishPreview;
  view.innerHTML = `
    <div class="page-wrap">
      <div class="page-head">
        <div><h1>发布 Agent 配置包</h1><p>上传配置包 zip 或 .apkg（含 .pi/bundle.json 及 .pi/ 内容），校验通过后即可发布分享。普通明文包与加密 APKG 包是两种固定类型。</p></div>
      </div>
      <div class="publish-layout">
        <div>
          <div class="panel">
            <div class="publish-type-row">
              <label class="type-option${state.publishOptions.packageType === "plain" ? " selected" : ""}">
                <input type="radio" name="publish-type" value="plain" ${state.publishOptions.packageType === "plain" ? "checked" : ""} />
                <div><b>普通明文压缩包</b><span>发布后提供 .zip 下载，可公开分享与导出明文</span></div>
              </label>
              <label class="type-option${state.publishOptions.packageType === "apkg" ? " selected" : ""}">
                <input type="radio" name="publish-type" value="apkg" ${state.publishOptions.packageType === "apkg" ? "checked" : ""} />
                <div><b>🔒 加密 APKG 包</b><span>由 AgentHUB 服务端加密为 .apkg，或直接上传 .apkg；发布后禁止导出明文包</span></div>
              </label>
            </div>
            <div id="apkg-options" class="apkg-options ${state.publishOptions.packageType === "apkg" ? "" : "hidden"}">
              <div class="apkg-options-title">加密 / 硬化选项（上传明文 zip 时由服务端 apkg-publisher 打包；直接上传 .apkg 时忽略）</div>
              <div class="apkg-capability">${state.capabilities?.apkg?.available
                ? `服务端加密打包已就绪 · 接收方指纹 ${esc(state.capabilities.apkg.recipientId || "-")}${state.capabilities.apkg.customer ? ` · 客户标识 ${esc(state.capabilities.apkg.customer)}` : " · 未配置水印客户标识"}`
                : `服务端加密打包未启用：${esc(state.capabilities?.apkg?.error || "需要配置 apkg-publisher")}（仍可上传已生成的 .apkg）`}</div>
              <div class="apkg-option-grid">
                <label><input type="checkbox" data-apkg-opt="harden" ${state.publishOptions.harden ? "checked" : ""} /> 硬化 JS/Python（harden）</label>
                <label><input type="checkbox" data-apkg-opt="pythonBytecode" ${state.publishOptions.pythonBytecode ? "checked" : ""} /> Python 字节码（CPython 3.11）</label>
                <label><input type="checkbox" data-apkg-opt="compilePython" ${state.publishOptions.compilePython ? "checked" : ""} /> Python 原生编译（与字节码互斥）</label>
                <label><input type="checkbox" data-apkg-opt="stripPythonDocstrings" ${state.publishOptions.stripPythonDocstrings ? "checked" : ""} /> 去掉 docstring（需原生编译）</label>
                <label><input type="checkbox" data-apkg-opt="watermarkMd" ${state.publishOptions.watermarkMd ? "checked" : ""} ${state.capabilities?.apkg?.watermarkAvailable ? "" : "disabled"} /> Markdown 零宽水印（需客户标识）</label>
                <label>有效期 <input type="date" data-apkg-opt="expiresAt" value="${esc(state.publishOptions.expiresAt)}" /></label>
                <label>最大导入次数 <input type="number" min="0" max="1000000" data-apkg-opt="maxImports" value="${esc(state.publishOptions.maxImports)}" placeholder="0 = 不限" /></label>
              </div>
            </div>
            <div class="upload-zone" id="upload-zone">
              <div class="up-icon">⬆️</div>
              <h3>${preview ? "重新上传配置包" : "拖拽 zip / .apkg 到此处，或点击选择文件"}</h3>
              <p>支持 .zip（Claude Code Plugin / Agent Skills / AGENTS.md / MCP / APM / canonical bundle）与已加密 .apkg，最大 200MB</p>
              <input id="publish-file" type="file" accept=".zip,.apkg,application/zip,application/octet-stream" />
              <button id="choose-file" class="btn btn-primary" type="button">${preview ? "选择新文件" : "选择文件"}</button>
              <span id="upload-status" class="muted small"></span>
            </div>
            <div id="publish-preview" class="preview-result">${preview ? renderPreviewHtml(preview) : ""}</div>
          </div>
        </div>
        <aside class="detail-side">
          <div class="side-card">
            <h3>发布须知</h3>
            <ul class="install-steps" style="padding-left:16px">
              <li>zip 根目录或包装目录内需要包含 <code>.pi/bundle.json</code>（或可识别的外部格式）。</li>
              <li><code>name</code> 是配置包唯一标识：官方或其他用户的名称不能占用。</li>
              <li>更新自己的 Agent 时，请提高 <code>version</code> 后重新上传。</li>
              <li>配置包通过路径、凭据、MCP 与技能结构校验后才能发布。</li>
              <li>发布内容会公开展示，请确认不包含密钥、隐私或未授权内容。</li>
            </ul>
          </div>
          <div class="side-card">
            <h3>没有现成配置包？</h3>
            <p class="muted small">可以在 pi-web 中安装 Agent Builder / skill-creator 等 Agent，让 Agent 帮你生成一个标准配置包后再上传发布。</p>
          </div>
        </aside>
      </div>
    </div>
  `;
  const fileInput = $("#publish-file");
  const uploadZone = $("#upload-zone");
  const choose = $("#choose-file");
  choose?.addEventListener("click", () => fileInput.click());
  uploadZone?.addEventListener("dragover", (event) => {
    event.preventDefault();
    uploadZone.classList.add("dragover");
  });
  uploadZone?.addEventListener("dragleave", () => uploadZone.classList.remove("dragover"));
  uploadZone?.addEventListener("drop", (event) => {
    event.preventDefault();
    uploadZone.classList.remove("dragover");
    const file = event.dataTransfer?.files?.[0];
    if (file) void uploadPublishFile(file);
  });
  fileInput?.addEventListener("change", () => {
    const file = fileInput.files?.[0];
    if (file) void uploadPublishFile(file);
  });
  $$('input[name="publish-type"]', view).forEach((radio) =>
    radio.addEventListener("change", () => {
      state.publishOptions.packageType = radio.value;
      $$(".type-option", view).forEach((label) => label.classList.toggle("selected", label.querySelector("input")?.checked));
      $("#apkg-options")?.classList.toggle("hidden", radio.value !== "apkg");
    }),
  );
  $$("[data-apkg-opt]", view).forEach((input) =>
    input.addEventListener("change", () => {
      const key = input.dataset.apkgOpt;
      state.publishOptions[key] = input.type === "checkbox" ? input.checked : input.value;
    }),
  );
  if (preview) bindPreviewForm(preview);
}

async function uploadPublishFile(file) {
  const lower = file.name.toLowerCase();
  const isApkgFile = lower.endsWith(".apkg");
  if (!lower.endsWith(".zip") && !isApkgFile) {
    toast("请选择 .zip 或 .apkg 格式的配置包", true);
    return;
  }
  if (isApkgFile) {
    state.publishOptions.packageType = "apkg";
  }
  if (!state.user) {
    navigate("#/login?next=%2Fpublish");
    return;
  }
  const status = $("#upload-status");
  if (status) status.innerHTML = `<span class="spinner"></span> 上传并校验中…`;
  try {
    const params = new URLSearchParams({ filename: file.name });
    params.set("packageType", isApkgFile ? "apkg" : state.publishOptions.packageType);
    if (!isApkgFile && state.publishOptions.packageType === "apkg") {
      for (const key of ["harden", "pythonBytecode", "compilePython", "stripPythonDocstrings", "watermarkMd"]) {
        if (state.publishOptions[key]) params.set(key, "true");
      }
      if (state.publishOptions.expiresAt) params.set("expiresAt", state.publishOptions.expiresAt);
      if (state.publishOptions.maxImports !== "" && state.publishOptions.maxImports !== null) {
        params.set("maxImports", String(state.publishOptions.maxImports));
      }
    }
    const payload = await api(`/api/v1/publish/preview?${params.toString()}`, {
      method: "POST",
      headers: { "Content-Type": isApkgFile ? "application/octet-stream" : file.type || "application/zip" },
      body: file,
    });
    state.publishPreview = payload;
    await renderPublish(new URLSearchParams());
    toast("预览已生成，请确认信息后发布");
  } catch (error) {
    if (status) status.textContent = "";
    showError(error);
  }
}

function renderIssuesHtml(validation) {
  if (!validation) return "";
  const issues = validation.issues || [];
  if (!issues.length) return `<div class="issue info">✓ 校验通过，没有发现问题</div>`;
  return `<div class="issue-list">${issues
    .slice(0, 12)
    .map(
      (issue) =>
        `<div class="issue ${esc(issue.severity)}"><b>${esc(issue.code)}</b>${issue.path ? ` <code>${esc(issue.path)}</code>` : ""} · ${esc(issue.message)}</div>`,
    )
    .join("")}</div>`;
}

function renderPreviewHtml(preview) {
  const isApkg = preview.packageType === "apkg";
  const apkgInfo = preview.apkg || null;
  const uploadedApkg = apkgInfo && apkgInfo.mode === "uploaded";
  const optionsSummary = apkgInfo?.mode === "pack-on-publish"
    ? Object.entries(apkgInfo.options || {})
        .filter(([, value]) => value === true || (typeof value === "string" && value) || (typeof value === "number" && value > 0))
        .map(([key, value]) => `${key}=${value}`)
        .join("，") || "默认选项"
    : "";
  return `
    <hr style="border:none;border-top:1px solid var(--border);margin:18px 0" />
    <div class="panel-head"><h2 class="panel-title">发布预览</h2><span class="badge ${preview.validation?.ok ? "published" : "deprecated"}">${preview.validation?.ok ? "校验通过" : "需要修正"}</span><span class="tag">${isApkg ? "🔒 加密 APKG" : "明文 ZIP"}</span></div>
    ${renderIssuesHtml(preview.validation)}
    ${isApkg ? `<div class="issue info">${uploadedApkg
      ? `已识别为加密 .apkg 上传：将在 AgentHUB 保存密文包与明文头元数据（接收方 ${esc(apkgInfo.recipient || "-")}，许可 ${apkgInfo.license?.expiresAt ? `有效期至 ${esc(String(apkgInfo.license.expiresAt).slice(0, 10))}` : "无有效期限制"}${apkgInfo.license?.maxImports ? ` · 最多导入 ${esc(apkgInfo.license.maxImports)} 次` : ""}）。发布后只提供 .apkg 下载，<b>不提供明文导出</b>；版本号已写入包体，不能在此修改。`
      : `将使用 AgentHUB 服务端 apkg-publisher 打包为加密 .apkg（${esc(optionsSummary)}）。发布后只保存和提供 .apkg 密文包，<b>不保存明文包、不提供明文导出</b>。`}</div>` : ""}
    ${preview.typeConflict ? `<div class="issue error">该配置包已按「${preview.typeConflict.existingType === "apkg" ? "加密 APKG" : "明文 ZIP"}」类型发布，新版本必须保持相同类型；当前选择的类型是「${preview.typeConflict.requestedType === "apkg" ? "加密 APKG" : "明文 ZIP"}」。</div>` : ""}
    ${preview.existingPackage ? `<div class="issue warning">已存在同名配置包 <b>${esc(preview.existingPackage.name)}</b>（作者：${esc(preview.existingPackage.ownerUsername)}${preview.existingPackage.official ? " · 官方" : ""}）。${preview.existingPackage.canPublishNewVersion ? "你是作者，可在更新 version 后发布新版本。" : "你不能使用该名称，请修改 .pi/bundle.json 的 name 后重新上传。"}</div>` : ""}
    <form id="publish-form" class="form-grid" style="margin-top:14px">
      <div class="form-grid two">
        <div class="field-wrap">
          <label>图标（Emoji）</label>
          <input name="icon" type="text" maxlength="16" value="${esc(preview.suggestions?.icon || "📦")}" />
          <div class="emoji-pick">${["📽️", "📊", "📝", "📄", "🧩", "🧪", "🛡️", "🚀", "🤖", "📦", "✨", "🧠"].map((emoji) => `<button type="button" data-emoji="${emoji}">${emoji}</button>`).join("")}</div>
        </div>
        <div class="field-wrap">
          <label>分类</label>
          <select name="category">${categoryOptions(preview.suggestions?.category || "productivity")}</select>
        </div>
      </div>
      <div class="form-grid two">
        <div class="field-wrap"><label>标题</label><input name="title" type="text" required maxlength="200" value="${esc(preview.draft?.title || "")}" /></div>
        <div class="field-wrap"><label>版本号</label><input name="version" type="text" required ${uploadedApkg ? "readonly" : ""} value="${esc(preview.draft?.version || "1.0.0")}" /><span class="field-hint">${uploadedApkg ? "版本号已写入加密包体，不能修改" : "更新已有 Agent 时请提高版本号"}</span></div>
      </div>
      <div class="field-wrap"><label>简介</label><textarea name="description" rows="4" maxlength="5000">${esc(preview.draft?.description || "")}</textarea></div>
      <div class="field-wrap"><label>标签（逗号分隔）</label><input name="tags" type="text" value="${esc((preview.draft?.tags || []).join(", "))}" /></div>
      <div class="meta-summary">
        <div><span class="meta-pill">包名 <code>${esc(preview.draft?.name || "")}</code></span> <span class="meta-pill">技能 ${esc((preview.draft?.skills || []).join(", ") || "-")}</span></div>
      </div>
      <div id="publish-error" class="form-error hidden"></div>
      <div class="row" style="display:flex;gap:8px;align-items:center">
        <button class="btn btn-primary btn-lg" type="submit" ${preview.validation?.ok ? "" : "disabled"}>发布到 Agent 广场</button>
        <button class="btn btn-ghost" type="button" id="reset-preview">取消预览</button>
      </div>
    </form>`;
}

function bindPreviewForm(preview) {
  const form = $("#publish-form");
  if (!form) return;
  $$("[data-emoji]", form).forEach((button) =>
    button.addEventListener("click", () => {
      form.querySelector('input[name="icon"]').value = button.dataset.emoji;
    }),
  );
  $("#reset-preview", form)?.addEventListener("click", () => {
    state.publishPreview = null;
    void renderPublish(new URLSearchParams());
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const button = form.querySelector('button[type="submit"]');
    const errorBox = $("#publish-error", form);
    button.disabled = true;
    errorBox.classList.add("hidden");
    try {
      const result = await api("/api/v1/publish", {
        method: "POST",
        body: {
          importId: preview.import.id,
          packageType: preview.packageType || "plain",
          title: data.get("title"),
          description: data.get("description"),
          tags: data.get("tags"),
          category: data.get("category"),
          icon: data.get("icon"),
          version: data.get("version"),
        },
      });
      state.publishPreview = null;
      toast("发布成功！");
      navigate(`#/p/${encodeURIComponent(result.version.packageName)}`);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove("hidden");
      button.disabled = false;
    }
  });
}

// --------------------------------------------------------------- login

async function renderLogin(params) {
  const view = $("#view");
  const next = params.get("next") || "/";
  if (state.user) {
    navigate(`#${next.startsWith("/") ? next : "/"}`);
    return;
  }
  const cfg = state.authConfig;
  const providers = Array.isArray(cfg.providers) && cfg.providers.length
    ? cfg.providers
    : cfg.platformConfigured
      ? [{ id: cfg.defaultProviderId || "default", label: "Agent 平台", publicUrl: cfg.platformPublicUrl, registerMode: cfg.registerMode }]
      : [];
  const providerSelect = providers.length > 1
    ? `<div class="field-wrap"><label>身份平台</label><select name="provider" id="login-provider">${providers
        .map((provider) => `<option value="${esc(provider.id)}">${esc(provider.label || provider.id)}</option>`)
        .join("")}</select><span class="field-hint">不同 WebUI 服务器可能接入不同的独立身份平台，请选择你的账号所在平台</span></div>`
    : "";
  view.innerHTML = `
    <div class="auth-card">
      <img class="auth-logo" src="/logo-mark.png" alt="AgentHUB" width="256" height="256" />
      <h1>登录 AgentHUB</h1>
      <p>使用独立的 Agent 身份平台账号登录，统一身份认证</p>
      ${
        cfg.authDisabled
          ? `<div class="form-success">当前为本地开发模式（AGENTHUB_AUTH_DISABLED），已自动以本地管理员身份使用，无需登录。</div><div class="modal-actions"><a class="btn btn-primary" href="#/">返回首页</a></div>`
          : `<form id="login-form" class="form-grid">
              ${providerSelect}
              <div class="field-wrap"><label>用户名</label><input name="username" type="text" required autocomplete="username" placeholder="身份平台用户名" /></div>
              <div class="field-wrap"><label>密码</label><input name="password" type="password" required autocomplete="current-password" placeholder="身份平台密码" /></div>
              <div id="login-error" class="form-error hidden"></div>
              <button class="btn btn-primary btn-lg" type="submit" style="width:100%">登录</button>
            </form>`
      }
      <div id="login-help" class="auth-note"></div>
    </div>`;
  const updateHelp = () => {
    const help = $("#login-help");
    if (!help) return;
    const select = $("#login-provider");
    const selected = providers.find((provider) => provider.id === (select?.value || providers[0]?.id)) || providers[0];
    const registerLink =
      selected?.publicUrl && selected?.registerMode && selected.registerMode !== "off"
        ? `<a href="${esc(selected.publicUrl)}" target="_blank" rel="noopener noreferrer">前往 ${esc(selected.label || "身份平台")} 注册账号</a>`
        : "";
    help.innerHTML = `AgentHUB 使用身份平台账号认证，不保存你的密码。${registerLink ? `<br/>还没有账号？${registerLink}` : ""}
      ${selected && selected.configured === false && !cfg.authDisabled ? `<br/><span style="color:var(--red)">当前身份平台认证服务未配置，请联系管理员。</span>` : ""}
      ${!providers.length && !cfg.authDisabled && cfg.platformConfigured === false ? `<br/><span style="color:var(--red)">当前未配置平台认证服务，请联系管理员。</span>` : ""}
      <br/><span class="muted small">已有 AgentHUB 账号？登录后可在「我的」里绑定其他独立身份平台，统一管理你发布的 Agents 包。</span>`;
  };
  updateHelp();
  $("#login-provider")?.addEventListener("change", updateHelp);
  const form = $("#login-form");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const box = $("#login-error");
    const button = form.querySelector('button[type="submit"]');
    box.classList.add("hidden");
    button.disabled = true;
    try {
      const providersSelected = $("#login-provider")?.value;
      await api("/api/v1/auth/login", {
        method: "POST",
        body: {
          username: data.get("username"),
          password: data.get("password"),
          ...(providersSelected ? { provider: providersSelected } : {}),
        },
      });
      await loadAuth();
      toast("登录成功");
      navigate(`#${next.startsWith("/") ? next : "/"}`);
    } catch (error) {
      box.textContent = error.message;
      box.classList.remove("hidden");
      button.disabled = false;
    }
  });
}

// ------------------------------------------------------------------ me

async function renderMe(params) {
  const view = $("#view");
  if (!state.user) {
    view.innerHTML = `
      <div class="login-prompt">
        <div class="big-icon">👤</div>
        <h2>登录后查看个人中心</h2>
        <p>管理你发布的 Agent、查看下载安装数据与收藏。</p>
        <a class="btn btn-primary btn-lg" href="#/login?next=%2Fme">去登录</a>
      </div>`;
    return;
  }
  const tab = params.get("tab") === "likes" ? "likes" : "published";
  const [mine, likes, identityPayload, tokenPayload] = await Promise.all([
    api("/api/v1/me/packages").then((p) => p.packages || []).catch(() => []),
    api("/api/v1/me/likes").then((p) => p.packages || []).catch(() => []),
    api("/api/v1/auth/identities").then((p) => p.identities || []).catch(() => []),
    api("/api/v1/auth/tokens").then((p) => p.tokens || []).catch(() => []),
  ]);
  const identities = identityPayload;
  const tokens = tokenPayload;
  const providers = Array.isArray(state.authConfig.providers) ? state.authConfig.providers : [];
  const canManageIdentity = Number(state.user.id) > 0;
  const items = tab === "likes" ? likes : mine;
  const totals = mine.reduce(
    (acc, pkg) => {
      acc.downloads += Number(pkg.downloads || 0);
      acc.installs += Number(pkg.installs || 0);
      acc.likes += Number(pkg.likes || 0);
      return acc;
    },
    { downloads: 0, installs: 0, likes: 0 },
  );
  const providerLabel = (id) => providers.find((provider) => provider.id === id)?.label || id || "-";
  const providerOptions = providers.length
    ? `<div class="field-wrap"><label>身份平台</label><select name="providerId">${providers
        .map((provider) => `<option value="${esc(provider.id)}">${esc(provider.label || provider.id)}</option>`)
        .join("")}</select></div>`
    : "";
  view.innerHTML = `
    <div class="page-wrap">
      <div class="page-head">
        <div><h1>个人中心</h1><p>${esc(state.user.username)} · ${state.user.role === "admin" ? "AgentHUB 管理员" : "AgentHUB 用户"}${state.user.providerId ? ` · 当前身份来源 ${esc(providerLabel(state.user.providerId))}` : ""}</p></div>
        <a class="btn btn-primary" href="#/publish">+ 发布新 Agent</a>
      </div>
      <div class="stat-cards">
        <div class="stat-card"><strong>${mine.length}</strong><span>我发布的 Agent</span></div>
        <div class="stat-card"><strong>${totals.downloads} / ${totals.installs}</strong><span>下载 / 安装次数</span></div>
        <div class="stat-card"><strong>${totals.likes}</strong><span>获得喜欢</span></div>
      </div>
      <div class="me-tabs">
        <a class="me-tab${tab === "published" ? " active" : ""}" href="#/me?tab=published">我的发布（${mine.length}）</a>
        <a class="me-tab${tab === "likes" ? " active" : ""}" href="#/me?tab=likes">我的收藏（${likes.length}）</a>
      </div>
      ${tab === "published" && mine.length ? `<section class="panel" style="margin-bottom:18px">
        <div class="panel-head"><h2 class="panel-title">最新版本审核进度</h2><span class="muted small">官方已审核标记按版本摘要绑定；发布新版本后需要重新审核</span></div>
        <div class="ws-list">
          ${mine
            .map((pkg) => {
              const status = pkg.reviewStatus || "unreviewed";
              const labels = { approved: "已审核", rejected: "已拒绝", revoked: "已撤销", unreviewed: "未审核", stale: "审核已失效" };
              const badgeClass = status === "approved" ? "published" : status === "unreviewed" ? "draft" : "deprecated";
              return `<div class="ws-row">
                <div class="main"><b><a href="#/p/${encodeURIComponent(pkg.name)}">${esc(pkg.title || pkg.name)}</a></b> <span class="muted">v${esc(pkg.latestPublishedVersion || pkg.latestVersion || "-")}</span><br/>
                <span class="muted small">${pkg.reviewed ? "当前版本符合直装/更新条件（可在 pi-web 中直接安装或更新）" : status === "approved" ? "已审核但当前最新版本状态需确认" : "通过管理员审核后将显示「官方已审核」并进入 WebUI 直装/更新 feed"}${pkg.reviewNote ? ` · 审核备注：${esc(pkg.reviewNote)}` : ""}${pkg.reviewUpdatedAt ? ` · ${formatDate(pkg.reviewUpdatedAt)}` : ""}</span></div>
                <span class="badge ${badgeClass}">${esc(labels[status] || status)}</span>
              </div>`;
            })
            .join("")}
        </div>
      </section>` : ""}
      <div class="grid card-grid">${renderCardGrid(items, tab === "likes" ? "还没有收藏喜欢的 Agent" : "你还没有发布过 Agent，去分享第一个吧")}</div>

      <div class="me-tools-grid">
        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">绑定的身份平台</h2><span class="muted small">${identities.length} 个</span></div>
          <p class="muted small">推荐部署为「一个 WebUI ↔ 一个 AgentHUB（共同部署）」并复用该平台的用户身份。仅当一个 AgentHUB 需要同时接入多个独立身份平台时，才需要在这里绑定多个平台账号；绑定后无论从哪个平台登录，都会管理同一批 Agents 包、收藏和令牌。</p>
          <div class="identity-list">
            ${identities.length
              ? identities
                  .map(
                    (identity) => `<div class="identity-row">
                      <div><b>${esc(providerLabel(identity.providerId))}</b> <code>${esc(identity.providerId)}</code><br/><span class="muted small">${esc(identity.username)}${identity.email ? ` · ${esc(identity.email)}` : ""} · 平台角色 ${esc(identity.providerRole || "user")}</span></div>
                      ${identities.length > 1 ? `<button class="btn btn-ghost btn-sm" type="button" data-unlink="${esc(identity.providerId)}">解绑</button>` : `<span class="muted small">主身份（至少保留一个）</span>`}
                    </div>`,
                  )
                  .join("")
              : `<span class="muted small">暂无绑定记录</span>`}
          </div>
          ${!canManageIdentity
            ? `<div class="issue info">当前为本地/服务身份，不支持绑定平台账号。</div>`
            : providers.length > 1
              ? `<form id="link-identity-form" class="form-grid" style="margin-top:14px">
                  ${providerOptions}
                  <div class="form-grid two">
                    <div class="field-wrap"><label>平台用户名</label><input name="username" type="text" autocomplete="username" placeholder="要绑定的平台用户名" /></div>
                    <div class="field-wrap"><label>平台密码</label><input name="password" type="password" autocomplete="current-password" placeholder="平台密码（或改用 API Key）" /></div>
                  </div>
                  <div class="field-wrap"><label>平台 API Key（可选，替代用户名密码）</label><input name="apiKey" type="password" autocomplete="off" placeholder="sk_..." /></div>
                  <div id="link-error" class="form-error hidden"></div>
                  <div><button class="btn btn-primary" type="submit">绑定到当前账号</button></div>
                </form>`
              : `<div class="issue info" style="margin-top:12px">当前为单身份平台部署（WebUI 与 AgentHUB 一一对应）：直接复用该平台的用户身份，无需额外绑定多个平台。</div>`}
        </section>

        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">MCP 访问令牌</h2><span class="muted small">${tokens.length} 个</span></div>
          <p class="muted small">发布 Agent 通过 HTTP MCP 调用 AgentHUB 时，在 pi-web 的 MCP 配置里使用：<br/><code>${esc(location.origin)}/mcp</code> + 请求头 <code>Authorization: Bearer ahub_...</code>。也可以使用身份平台 API Key（<code>sk_...</code>）加 <code>X-Auth-Provider: &lt;providerId&gt;</code>。令牌按创建时的角色授权，只保存哈希，请勿放入共享配置包。</p>
          ${canManageIdentity
            ? `<form id="token-form" class="form-grid">
                <div class="form-grid two">
                  <div class="field-wrap"><label>令牌名称</label><input name="name" type="text" maxlength="80" placeholder="例如：发布 Agent" /></div>
                  <div class="field-wrap"><label>有效期（天，可空）</label><input name="expiresInDays" type="number" min="1" max="3650" placeholder="不过期" /></div>
                </div>
                <div id="token-error" class="form-error hidden"></div>
                <div><button class="btn btn-primary" type="submit">创建访问令牌</button></div>
              </form>
              <div id="token-result" style="margin-top:12px"></div>`
            : `<div class="issue info">当前为本地/服务身份，不支持创建访问令牌。</div>`}
          <div class="token-list" style="margin-top:12px">
            ${tokens.length
              ? tokens
                  .map(
                    (token) => `<div class="identity-row">
                      <div><b>${esc(token.name)}</b> <code>${esc(token.prefix)}…</code><br/><span class="muted small">角色 ${esc(token.role)} · 创建 ${formatDate(token.createdAt)}${token.expiresAt ? ` · 过期 ${formatDate(token.expiresAt)}` : " · 不过期"}${token.lastUsedAt ? ` · 最近使用 ${formatDate(token.lastUsedAt)}` : ""}</span></div>
                      <button class="btn btn-ghost btn-sm" type="button" data-revoke-token="${esc(token.id)}">撤销</button>
                    </div>`,
                  )
                  .join("")
              : `<span class="muted small">还没有 MCP 访问令牌</span>`}
          </div>
        </section>
      </div>
    </div>`;

  $$("[data-unlink]", view).forEach((button) =>
    button.addEventListener("click", async () => {
      try {
        await api("/api/v1/auth/unlink", { method: "POST", body: { providerId: button.dataset.unlink } });
        toast("已解绑身份平台");
        await renderMe(params);
      } catch (error) {
        showError(error);
      }
    }),
  );
  $$("[data-revoke-token]", view).forEach((button) =>
    button.addEventListener("click", async () => {
      try {
        await api(`/api/v1/auth/tokens/${encodeURIComponent(button.dataset.revokeToken)}`, { method: "DELETE" });
        toast("已撤销访问令牌");
        await renderMe(params);
      } catch (error) {
        showError(error);
      }
    }),
  );
  $("#link-identity-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const box = $("#link-error", form);
    box.classList.add("hidden");
    try {
      const result = await api("/api/v1/auth/link", {
        method: "POST",
        body: {
          providerId: data.get("providerId") || undefined,
          username: data.get("username") || undefined,
          password: data.get("password") || undefined,
          apiKey: data.get("apiKey") || undefined,
        },
      });
      toast(result.linked === "already_linked" ? "该平台账号已绑定到当前账号" : "绑定成功");
      await loadAuth();
      await renderMe(params);
    } catch (error) {
      box.textContent = error.message;
      box.classList.remove("hidden");
    }
  });
  $("#token-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const box = $("#token-error", form);
    box.classList.add("hidden");
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const rawDays = String(data.get("expiresInDays") || "").trim();
      const result = await api("/api/v1/auth/tokens", {
        method: "POST",
        body: {
          name: data.get("name") || undefined,
          ...(rawDays ? { expiresInDays: Number(rawDays) } : {}),
        },
      });
      const resultBox = $("#token-result");
      if (resultBox) {
        resultBox.innerHTML = `<div class="issue warning"><b>令牌只显示这一次，请立即复制保存：</b><div class="token-secret"><code>${esc(result.token)}</code><button class="btn btn-sm" id="copy-token" type="button">复制令牌</button></div><div class="muted small" style="margin-top:6px">MCP 端点：${esc(location.origin)}/mcp · 请求头 Authorization: Bearer &lt;令牌&gt;</div></div>`;
        $("#copy-token")?.addEventListener("click", () => copyText(result.token, "令牌已复制"));
      }
      form.reset();
      toast("访问令牌已创建");
    } catch (error) {
      box.textContent = error.message;
      box.classList.remove("hidden");
    } finally {
      button.disabled = false;
    }
  });
}

// ----------------------------------------------------------- workspace

async function renderWorkspace(params) {
  const view = $("#view");
  if (!state.user || state.user.role !== "admin") {
    view.innerHTML = `<div class="login-prompt"><div class="big-icon">🛠️</div><h2>管理台仅管理员可用</h2><p>请使用 Agent 平台管理员账号登录。</p><a class="btn btn-primary" href="#/">返回首页</a></div>`;
    return;
  }
  const tab = ["imports", "reviews", "connections", "runs", "audit"].includes(params.get("tab")) ? params.get("tab") : "imports";
  state.workspaceTab = tab;
  view.innerHTML = `
    <div class="page-wrap">
      <div class="page-head"><div><h1>管理台</h1><p>导入包管理、Agent 连接、运行测试与审计日志</p></div></div>
      <div class="workspace-tabs">
        ${[
          ["imports", "导入包"],
          ["reviews", "官方审核"],
          ["connections", "Agent 连接"],
          ["runs", "运行 / 测试"],
          ["audit", "审计日志"],
        ]
          .map(([id, label]) => `<a class="workspace-tab${tab === id ? " active" : ""}" href="#/workspace?tab=${id}">${label}</a>`)
          .join("")}
      </div>
      <div id="workspace-content"><div class="loading-block"><span class="spinner"></span> 加载中…</div></div>
    </div>`;
  try {
    if (tab === "imports") await renderWorkspaceImports();
    else if (tab === "reviews") await renderWorkspaceReviews();
    else if (tab === "connections") await renderWorkspaceConnections();
    else if (tab === "runs") await renderWorkspaceRuns();
    else await renderWorkspaceAudit();
  } catch (error) {
    showError(error);
  }
}

async function renderWorkspaceImports() {
  const container = $("#workspace-content");
  const payload = await api("/api/v1/imports").catch(() => ({ imports: [] }));
  container.innerHTML = `
    <div class="workspace-grid">
      <div class="workspace-card">
        <h3>管理员导入配置包</h3>
        <p class="muted small">上传 zip 预览并校验，再应用为草稿或发布。</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input id="ws-import-file" type="file" accept=".zip,application/zip" />
          <button id="ws-import-upload" class="btn btn-primary btn-sm" type="button">上传并预览</button>
        </div>
        <div id="ws-import-result" class="small" style="margin-top:10px"></div>
      </div>
      <div class="workspace-card">
        <h3>最近导入（${payload.imports.length}）</h3>
        <div class="ws-list">
          ${payload.imports.length ? payload.imports.map((row) => `<div class="ws-row"><div class="main"><b>${esc(row.packageName || "(未知)")}@${esc(row.packageVersion || "?")}</b><br/><span class="muted">${esc(row.format)} · ${esc(row.status)} · ${formatDate(row.createdAt)}</span></div><span class="badge ${esc(row.status)}">${esc(row.status)}</span></div>`).join("") : `<span class="muted">暂无导入记录</span>`}
        </div>
      </div>
    </div>`;
  $("#ws-import-upload")?.addEventListener("click", async () => {
    const file = $("#ws-import-file").files?.[0];
    if (!file) {
      toast("请选择 zip 文件", true);
      return;
    }
    try {
      const result = await api(`/api/v1/imports?filename=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: file,
      });
      const box = $("#ws-import-result");
      box.innerHTML = `
        <div class="issue ${result.validation?.ok ? "info" : "warning"}">${result.validation?.ok ? "校验通过" : "校验存在问题"}</div>
        ${renderIssuesHtml(result.validation)}
        <div style="display:flex;gap:6px;margin-top:8px">
          <button class="btn btn-sm" id="ws-apply-draft" type="button">应用为草稿</button>
          <button class="btn btn-primary btn-sm" id="ws-apply-publish" type="button">发布</button>
        </div>`;
      const apply = async (publish) => {
        try {
          const applied = await api(`/api/v1/imports/${encodeURIComponent(result.import.id)}/apply`, {
            method: "POST",
            body: { publish, replace: true },
          });
          toast(`已应用 ${applied.version.packageName}@${applied.version.version}`);
          await renderWorkspaceImports();
        } catch (error) {
          showError(error);
        }
      };
      $("#ws-apply-draft")?.addEventListener("click", () => apply(false));
      $("#ws-apply-publish")?.addEventListener("click", () => apply(true));
    } catch (error) {
      showError(error);
    }
  });
}

async function renderWorkspaceConnections() {
  const container = $("#workspace-content");
  const payload = await api("/api/v1/connections");
  state.workspaceConnections = payload.connections || [];
  container.innerHTML = `
    <div class="workspace-grid">
      <div class="workspace-card">
        <h3>新增 Agent 连接</h3>
        <form id="ws-conn-form" class="ws-form">
          <label>名称 <input name="name" required placeholder="例如：测试 VM pi-web" /></label>
          <div class="ws-form row2">
            <label>类型 <select name="kind"><option value="pi-web">pi-web</option><option value="fake">fake（开发）</option></select></label>
            <label>项目 ID <input name="defaultProjectId" placeholder="project id" /></label>
          </div>
          <label>WebUI 地址 <input name="baseUrl" required placeholder="http://127.0.0.1:30141" /></label>
          <label>API Key <input name="apiKey" type="password" placeholder="sk_...（写入后不回显）" /></label>
          <button class="btn btn-primary btn-sm" type="submit">创建连接</button>
        </form>
      </div>
      <div class="workspace-card">
        <h3>已配置连接（${state.workspaceConnections.length}）</h3>
        <div class="ws-list">
          ${state.workspaceConnections.length ? state.workspaceConnections.map((conn) => `
            <div class="ws-row">
              <div class="main"><b>${esc(conn.name)}</b> <span class="badge">${esc(conn.kind)}</span><br/><span class="muted">${esc(conn.baseUrl)} · Key ${conn.hasKey ? "已保存" : "未配置"} · ${conn.lastHealth ? (conn.lastHealth.ok ? "健康" : "异常") : "未测试"}</span></div>
              <div style="display:flex;gap:6px"><button class="btn btn-sm" data-test-conn="${esc(conn.id)}" type="button">测试</button><button class="btn btn-danger btn-sm" data-del-conn="${esc(conn.id)}" type="button">删除</button></div>
            </div>`).join("") : `<span class="muted">暂无连接</span>`}
        </div>
      </div>
    </div>`;
  $("#ws-conn-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      await api("/api/v1/connections", {
        method: "POST",
        body: {
          name: data.get("name"),
          kind: data.get("kind"),
          baseUrl: data.get("baseUrl"),
          apiKey: data.get("apiKey") || undefined,
          defaultProjectId: data.get("defaultProjectId") || undefined,
        },
      });
      toast("连接已创建");
      await renderWorkspaceConnections();
    } catch (error) {
      showError(error);
    }
  });
  $$("[data-test-conn]", container).forEach((button) =>
    button.addEventListener("click", async () => {
      try {
        const health = await api(`/api/v1/connections/${encodeURIComponent(button.dataset.testConn)}/test`, { method: "POST" });
        toast(health.ok ? "连接成功" : `连接失败：${health.error || "unknown"}`, !health.ok);
        await renderWorkspaceConnections();
      } catch (error) {
        showError(error);
      }
    }),
  );
  $$("[data-del-conn]", container).forEach((button) =>
    button.addEventListener("click", async () => {
      if (!confirm("删除该连接及保存的 API Key？")) return;
      try {
        await api(`/api/v1/connections/${encodeURIComponent(button.dataset.delConn)}`, { method: "DELETE" });
        toast("已删除");
        await renderWorkspaceConnections();
      } catch (error) {
        showError(error);
      }
    }),
  );
}

async function renderWorkspaceRuns() {
  const container = $("#workspace-content");
  const [runsPayload, connPayload] = await Promise.all([
    api("/api/v1/runs").catch(() => ({ runs: [] })),
    api("/api/v1/connections").catch(() => ({ connections: [] })),
  ]);
  state.workspaceConnections = connPayload.connections || [];
  const runs = runsPayload.runs || [];
  container.innerHTML = `
    <div class="workspace-grid">
      <div class="workspace-card">
        <h3>发起运行</h3>
        <form id="ws-run-form" class="ws-form">
          <label>连接 <select name="connectionId">${state.workspaceConnections.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(c.kind)})</option>`).join("") || `<option value="">（无连接）</option>`}</select></label>
          <label>用途 <select name="purpose"><option value="invoke">invoke</option><option value="assistant">assistant</option></select></label>
          <label>提示词 <textarea name="prompt" rows="4" required></textarea></label>
          <button class="btn btn-primary btn-sm" type="submit">开始运行</button>
        </form>
        <div id="ws-run-view" class="small" style="margin-top:12px"></div>
      </div>
      <div class="workspace-card">
        <h3>运行记录（${runs.length}）</h3>
        <div class="ws-list">
          ${runs.length ? runs.map((run) => `<div class="ws-row"><div class="main"><b>${esc(run.purpose)}</b> · ${esc(run.id.slice(0, 8))}<br/><span class="muted">${esc(run.status)} · ${formatDate(run.createdAt)}${run.error ? ` · ${esc(run.error)}` : ""}</span></div><button class="btn btn-sm" data-view-run="${esc(run.id)}" type="button">查看</button></div>`).join("") : `<span class="muted">暂无运行记录</span>`}
        </div>
      </div>
    </div>`;
  $("#ws-run-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const created = await api("/api/v1/runs", {
        method: "POST",
        body: { connectionId: data.get("connectionId"), purpose: data.get("purpose"), prompt: data.get("prompt") },
      });
      toast("已发起运行");
      await showWorkspaceRun(created.run.id);
      await renderWorkspaceRunsListOnly(created.run.id);
    } catch (error) {
      showError(error);
    }
  });
  $$("[data-view-run]", container).forEach((button) => button.addEventListener("click", () => showWorkspaceRun(button.dataset.viewRun)));
}

async function renderWorkspaceRunsListOnly() {
  const payload = await api("/api/v1/runs").catch(() => ({ runs: [] }));
  const list = $(".ws-list", $("#workspace-content"));
  if (list) {
    list.innerHTML = (payload.runs || []).map((run) => `<div class="ws-row"><div class="main"><b>${esc(run.purpose)}</b> · ${esc(run.id.slice(0, 8))}<br/><span class="muted">${esc(run.status)} · ${formatDate(run.createdAt)}${run.error ? ` · ${esc(run.error)}` : ""}</span></div><button class="btn btn-sm" data-view-run="${esc(run.id)}" type="button">查看</button></div>`).join("") || `<span class="muted">暂无运行记录</span>`;
    $$("[data-view-run]", list).forEach((button) => button.addEventListener("click", () => showWorkspaceRun(button.dataset.viewRun)));
  }
}

async function showWorkspaceRun(runId) {
  const viewBox = $("#ws-run-view");
  if (viewBox) viewBox.innerHTML = `<div class="loading-block"><span class="spinner"></span> 加载运行事件…</div>`;
  try {
    const { run } = await api(`/api/v1/runs/${encodeURIComponent(runId)}`);
    const log = document.createElement("div");
    log.className = "event-log";
    const response = await fetch(`/api/v1/runs/${encodeURIComponent(runId)}/events`, { credentials: "same-origin" });
    let text = "";
    if (response.ok) text = await response.text();
    const rows = text
      .split("\n\n")
      .map((block) => block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n"))
      .filter(Boolean)
      .map((raw) => {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    if (viewBox) {
      viewBox.innerHTML = `<div style="margin-bottom:6px"><b>${esc(run.purpose)}</b> · ${esc(run.status)} <span class="muted">${esc(run.id)}</span></div>`;
      viewBox.appendChild(log);
      log.innerHTML = rows.length ? rows.map((row) => `<div class="ev ${esc(String(row.type || "").replaceAll(".", "\\."))}">#${esc(row.seq)} ${esc(row.type)}: ${esc(JSON.stringify(row.payload))}</div>`).join("") : `<span class="muted">暂无事件</span>`;
    }
  } catch (error) {
    showError(error);
  }
}

async function renderWorkspaceReviews() {
  const container = $("#workspace-content");
  const payload = await api("/api/v1/reviews").catch(() => ({ reviews: [] }));
  const reviews = payload.reviews || [];
  const labels = { approved: "已审核", rejected: "已拒绝", revoked: "已撤销", unreviewed: "未审核", stale: "审核已失效" };
  const badgeClass = (status) => (status === "approved" ? "published" : status === "unreviewed" ? "draft" : "deprecated");
  container.innerHTML = `
    <div class="workspace-card">
      <h3>官方已审核管理（${reviews.length}）</h3>
      <p class="muted small">审核绑定到具体版本的 sha256 摘要；同一版本内容变化会自动失效。只有<b>最新已发布版本</b>通过审核的 Agents 包才带「官方已审核」标记，并进入 WebUI 直装/更新 feed（<code>/api/v1/reviewed/packages</code>）。发布新版本后需要管理员重新审核。</p>
      <div class="ws-list">
        ${reviews.length
          ? reviews
              .map(
                (row, index) => `<div class="ws-row" style="align-items:flex-start">
                  <div class="main">
                    <b>${esc(row.packageName)}@${esc(row.version)}</b>
                    ${row.latestPublished ? `<span class="tag">最新发布</span>` : ""}
                    ${row.packageType === "apkg" ? `<span class="tag">🔒 APKG</span>` : `<span class="tag">明文 ZIP</span>`}
                    <br/>
                    <span class="muted">${esc(row.title)} · 作者 ${esc(row.ownerName || "-")} · 摘要 <code>${esc(String(row.digest || "").slice(0, 12))}…</code>${row.reviewer ? ` · 审核人 ${esc(row.reviewer)}` : ""}${row.note ? ` · 备注 ${esc(row.note)}` : ""}</span>
                    <div class="review-actions">
                      <input class="review-note" data-review-note="${index}" type="text" maxlength="1000" placeholder="审核备注（可选）" />
                      <button class="btn btn-primary btn-sm" type="button" data-review-index="${index}" data-decision="approved">通过审核</button>
                      <button class="btn btn-sm" type="button" data-review-index="${index}" data-decision="rejected">拒绝</button>
                      <button class="btn btn-sm" type="button" data-review-index="${index}" data-decision="revoked">撤销审核</button>
                    </div>
                  </div>
                  <span class="badge ${badgeClass(row.reviewStatus)}">${esc(labels[row.reviewStatus] || row.reviewStatus)}</span>
                </div>`,
              )
              .join("")
          : `<span class="muted">暂无版本记录</span>`}
      </div>
    </div>`;
  $$("[data-review-index]", container).forEach((button) =>
    button.addEventListener("click", async () => {
      const row = reviews[Number(button.dataset.reviewIndex)];
      if (!row) return;
      const noteInput = container.querySelector(`[data-review-note="${button.dataset.reviewIndex}"]`);
      button.disabled = true;
      try {
        await api(`/api/v1/packages/${encodeURIComponent(row.packageName)}/versions/${encodeURIComponent(row.version)}/review`, {
          method: "POST",
          body: { decision: button.dataset.decision, note: noteInput?.value || undefined },
        });
        toast(button.dataset.decision === "approved" ? "已通过审核" : button.dataset.decision === "rejected" ? "已拒绝审核" : "已撤销审核");
        await renderWorkspaceReviews();
      } catch (error) {
        showError(error);
        button.disabled = false;
      }
    }),
  );
}

async function renderWorkspaceAudit() {
  const container = $("#workspace-content");
  const payload = await api("/api/v1/audit?limit=100").catch(() => ({ events: [] }));
  const events = payload.events || [];
  container.innerHTML = `
    <div class="workspace-card">
      <h3>审计日志（${events.length}）</h3>
      <div class="ws-list">
        ${events.length ? events.map((event) => `<div class="ws-row"><div class="main"><b>${esc(event.action)}</b> · ${esc(event.actor)}<br/><span class="muted">${esc(event.at)} · ${esc(event.targetType || "")} ${esc(event.targetId || "")}${event.detail ? ` · ${esc(JSON.stringify(event.detail))}` : ""}</span></div><span class="badge">${esc(event.outcome)}</span></div>`).join("") : `<span class="muted">暂无审计事件</span>`}
      </div>
    </div>`;
}

// -------------------------------------------------------------- router

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [pathPart, queryPart = ""] = raw.split("?");
  const parts = pathPart.split("/").filter(Boolean);
  return { path: `/${parts.join("/")}`, parts, params: new URLSearchParams(queryPart) };
}

async function route() {
  if (state.eventSource) {
    try {
      state.eventSource.close();
    } catch {
      // ignore
    }
    state.eventSource = null;
  }
  state.route = parseRoute();
  renderHeaderNav();
  const view = $("#view");
  const r = state.route;
  try {
    if (r.parts.length === 0) await renderHome();
    else if (r.parts[0] === "packages") await loadPackages(r.params);
    else if (r.parts[0] === "p" && r.parts[1]) await renderDetail(decodeURIComponent(r.parts[1]), r.params);
    else if (r.parts[0] === "publish") await renderPublish(r.params);
    else if (r.parts[0] === "login") await renderLogin(r.params);
    else if (r.parts[0] === "me") await renderMe(r.params);
    else if (r.parts[0] === "workspace") await renderWorkspace(r.params);
    else {
      view.innerHTML = `<div class="login-prompt"><div class="big-icon">🧭</div><h2>页面不存在</h2><p>返回 Agent 广场继续浏览。</p><a class="btn btn-primary" href="#/">返回首页</a></div>`;
    }
  } catch (error) {
    if (error.status === 401) {
      navigate(`#/login?next=${encodeURIComponent(currentPathWithQuery())}`);
      return;
    }
    view.innerHTML = `<div class="login-prompt"><div class="big-icon">😵</div><h2>加载失败</h2><p>${esc(error.message)}</p><button class="btn btn-primary" type="button" onclick="location.reload()">重试</button></div>`;
  }
  window.scrollTo({ top: 0 });
}

async function init() {
  await loadAuth().catch(() => {});
  const categories = await api("/api/v1/categories").catch(() => ({ categories: [] }));
  state.categories = categories.categories || [];
  $("#header-search-btn")?.addEventListener("click", () => {
    if (state.route.path === "/") {
      $("#hero-search-input")?.focus();
    } else {
      navigate("#/packages");
    }
  });
  window.addEventListener("hashchange", () => {
    void route();
  });
  await route();
}

void init();
