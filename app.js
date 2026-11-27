/**
 * PyDrill 题库后台 (Admin) 纯静态版应用脚本
 * 免服务端 · 快照更新检测 · 8科/小节联动筛选 · 原地审改 · 一键复制审阅反馈
 */

// 常量配置
const STORAGE_KEY_QUESTIONS = "pydrill_admin_questions_draft";
const STORAGE_KEY_META = "pydrill_admin_meta";

const OFFICIAL_TOPICS = [
  "字符串/循环",
  "元组/引用",
  "函数/默认参数",
  "列表/切片",
  "字典",
  "作用域/变量",
  "类/对象",
  "异常处理",
];

const OFFICIAL_TOPIC_SET = new Set(OFFICIAL_TOPICS);

const SUBTOPIC_ORDER = {
  "字符串/循环": ["字符串操作", "循环控制"],
  "元组/引用": ["元组基础", "引用与可变性", "同一性与拷贝"],
  "函数/默认参数": ["函数定义与返回值", "参数传递与调用", "默认参数机制"],
  "列表/切片": ["切片索引与步长", "列表修改与拷贝"],
  "字典": ["访问与成员检查", "常用字典方法", "键的特性与哈希"],
  "作用域/变量": ["全局与局部变量", "变量生命周期", "嵌套作用域与闭包"],
  "类/对象": ["类属性与实例属性", "方法定义与调用", "继承与特殊方法"],
  "异常处理": ["异常捕获与匹配", "流程控制与清理", "异常抛出与自定义"],
};

// 全局应用状态
const state = {
  questions: [],
  tags: [],
  tagStats: null,
  prodIds: new Set(),
  remoteSnapshotMap: new Map(), // id -> 远端快照原始题对象（用于生成审核反馈 diff）
  remoteFingerprint: null,
  draftBaseFingerprint: null,
  isDraftLoaded: false,
  draftTime: null,

  // 审阅意见（{ [qid]: "意见文本" }，保存在本地草稿 meta 中）
  reviewFeedbacks: {},
  feedbackTargetQid: null,

  // 筛选与检索
  filterStatus: "all", // all | needs_review | draft | verified
  filterScope: "all", // all | prod | v2_only | official | non_official
  selectedTags: new Set(), // 组合标签多选 (交集)
  filterSource: "all", // 来源筛选
  filterAddedAt: "all", // 入库日期筛选
  filterTopic: "all", // Topic 筛选
  filterSubtopic: "all", // 小节筛选
  filterType: "all", // 题型筛选
  filterDifficulty: "all", // 难度筛选
  filterIdStart: "", // 题号范围起
  filterIdEnd: "", // 题号范围止
  filterNote: "all", // 备注/标记: all | has_note | marked | has_feedback
  sortBy: "id_asc", // id_asc | id_desc | edited_desc | added_desc | added_asc
  searchKeyword: "",

  // 批量操作勾选
  selectedQuestionIds: new Set(),

  // 编辑模态框状态
  editingQuestion: null,
  editSelectedTags: new Set(),

  // 待导入数据暂存
  pendingImportData: null,
};

// 标记题关键词（含任一即算标记题）
const MARKED_NOTE_KEYWORDS = ["重复", "格式", "多选", "多答案"];

function titleCharLen(title) {
  return String(title || "").replace(/\s+/g, "").length;
}

// 解析题号中的纯数字，如 "q100" -> 100
function parseIdNumber(val) {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (!str) return null;
  const m = str.match(/^q?(\d+)$/i);
  if (m) return parseInt(m[1], 10);
  const num = parseInt(str, 10);
  return isNaN(num) ? null : num;
}

function isMarkedQuestion(q) {
  if (!q || !q.editNote) return false;
  return MARKED_NOTE_KEYWORDS.some((kw) => q.editNote.includes(kw));
}

function hasNote(q) {
  return Boolean(q && q.editNote && q.editNote.trim().length > 0);
}

// 计算题库快照轻量指纹，用于判断远端是否推送了新版本
function computeQuestionsFingerprint(list) {
  if (!Array.isArray(list)) return "";
  let hash = 2166136261;
  for (const q of list) {
    const sig = `${q.id}|${q.status}|${q.revision || 0}|${q.lastEditedAt || ""}|${q.title || ""}|${q.answer || ""}|${(q.code || "").length}`;
    for (let i = 0; i < sig.length; i++) {
      hash ^= sig.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return `${list.length}:${(hash >>> 0).toString(16)}`;
}

// 题目比较器
function compareQuestions(a, b, sortBy) {
  const numA = parseIdNumber(a.id) ?? 0;
  const numB = parseIdNumber(b.id) ?? 0;

  if (sortBy === "id_desc") return numB - numA;
  if (sortBy === "id_asc") return numA - numB;

  if (sortBy === "edited_desc") {
    const tA = a.lastEditedAt ? Date.parse(a.lastEditedAt) : 0;
    const tB = b.lastEditedAt ? Date.parse(b.lastEditedAt) : 0;
    const vA = isNaN(tA) ? 0 : tA;
    const vB = isNaN(tB) ? 0 : tB;
    if (vA !== vB) return vB - vA;
    return numA - numB;
  }

  if (sortBy === "added_desc" || sortBy === "added_asc") {
    const isUnknownA = !a.addedAt || a.addedAt === "未知";
    const isUnknownB = !b.addedAt || b.addedAt === "未知";
    if (isUnknownA && !isUnknownB) return 1;
    if (!isUnknownA && isUnknownB) return -1;
    if (isUnknownA && isUnknownB) return numA - numB;
    const dateCmp =
      sortBy === "added_desc"
        ? b.addedAt.localeCompare(a.addedAt)
        : a.addedAt.localeCompare(b.addedAt);
    return dateCmp !== 0 ? dateCmp : numA - numB;
  }

  return numA - numB;
}

// UI 提示 Toast
function showToast(message, type = "info") {
  if (typeof document === "undefined") return;
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(10px)";
    setTimeout(() => toast.remove(), 250);
  }, 3000);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatTime(isoStr) {
  if (!isoStr) return "—";
  try {
    const d = new Date(isoStr);
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch (e) {
    return isoStr;
  }
}

function updateDraftIndicator() {
  const indicator = document.getElementById("draftIndicator");
  if (!indicator) return;
  if (state.isDraftLoaded) {
    indicator.className = "draft-indicator active";
    indicator.innerHTML = `📝 本地草稿 (${formatTime(state.draftTime)})`;
    indicator.title = "当前正在使用保存在浏览器本地的修改草稿";
  } else {
    indicator.className = "draft-indicator clean";
    indicator.innerHTML = "📄 最新线上快照";
    indicator.title = "当前直接使用 ./data/questions.json 最新线上快照";
  }
}

function saveDraftToStorage() {
  if (typeof localStorage === "undefined") return;
  try {
    const meta = {
      updatedAt: new Date().toISOString(),
      baseFingerprint: state.draftBaseFingerprint || state.remoteFingerprint || null,
      reviewFeedbacks: state.reviewFeedbacks || {},
    };
    localStorage.setItem(STORAGE_KEY_QUESTIONS, JSON.stringify(state.questions));
    localStorage.setItem(STORAGE_KEY_META, JSON.stringify(meta));
    state.isDraftLoaded = true;
    state.draftTime = meta.updatedAt;
    state.draftBaseFingerprint = meta.baseFingerprint;
    updateDraftIndicator();
    updateFeedbackBadge();
  } catch (err) {
    console.error("localStorage 写入失败:", err);
    showToast("浏览器本地存储已满或受限，草稿保存失败", "error");
  }
}

function loadDraftFromStorage() {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_QUESTIONS);
    const metaRaw = localStorage.getItem(STORAGE_KEY_META);
    if (!raw) return null;
    const list = JSON.parse(raw);
    const meta = metaRaw ? JSON.parse(metaRaw) : null;
    if (Array.isArray(list) && list.length > 0) {
      return { list, meta };
    }
  } catch (err) {
    console.warn("读取本地草稿解析失败:", err);
  }
  return null;
}

function clearStorageDraft() {
  if (typeof localStorage !== "undefined") {
    localStorage.removeItem(STORAGE_KEY_QUESTIONS);
    localStorage.removeItem(STORAGE_KEY_META);
  }
  state.isDraftLoaded = false;
  state.draftTime = null;
  state.draftBaseFingerprint = null;
  state.reviewFeedbacks = {};
  updateDraftIndicator();
  updateFeedbackBadge();
}

// 计算本轮与远端快照的审核变更汇总
function collectReviewDecisions() {
  const approved = [];
  const feedbacks = [];
  const edited = [];

  for (const q of state.questions) {
    const remote = state.remoteSnapshotMap.get(q.id);
    const fb = (state.reviewFeedbacks[q.id] || "").trim();
    if (fb) {
      feedbacks.push({ id: q.id, title: q.title || "", note: fb });
    }
    if (remote) {
      if (remote.status !== "verified" && q.status === "verified") {
        approved.push(q.id);
      }
      if ((Number(q.revision) || 0) > (Number(remote.revision) || 0)) {
        edited.push({
          id: q.id,
          title: q.title || "",
          editNote: (q.editNote || "").trim(),
        });
      }
    }
  }
  return { approved, feedbacks, edited };
}

function updateFeedbackBadge() {
  if (typeof document === "undefined") return;
  const badge = document.getElementById("feedbackChangeBadge");
  if (!badge) return;
  const { approved, feedbacks, edited } = collectReviewDecisions();
  const total = new Set([
    ...approved,
    ...feedbacks.map((x) => x.id),
    ...edited.map((x) => x.id),
  ]).size;
  badge.textContent = total > 0 ? `(${total})` : "";
}

// 实时计算标签看板分布 (遵循 rebuild_tag_stats.py 算法)
function computeTagStats(questions, tags) {
  const counts = {};
  for (const q of questions) {
    for (const name of q.tags || []) {
      counts[name] = (counts[name] || 0) + 1;
    }
  }
  let totalTagHits = 0;
  for (const k in counts) totalTagHits += counts[k];
  const totalWeight = tags.reduce((sum, t) => sum + (Number(t.weight) || 0), 0);

  const stats = tags.map((t) => {
    const actual = counts[t.name] || 0;
    const expected = totalWeight > 0 ? (t.weight / totalWeight) * totalTagHits : 0;
    return {
      id: t.id,
      name: t.name,
      weight: t.weight,
      tier: t.tier,
      actualCount: actual,
      expectedShare: Math.round(expected * 100) / 100,
      deficit: Math.round((expected - actual) * 100) / 100,
    };
  });

  return {
    questionCount: questions.length,
    totalTagHits,
    totalWeight,
    tags: stats,
  };
}

// 从 URL 查询参数初始化筛选状态
function applyFiltersFromUrl() {
  if (typeof window === "undefined" || !window.location.search) return;
  const params = new URLSearchParams(window.location.search);
  const status = params.get("status");
  if (["all", "needs_review", "draft", "verified"].includes(status)) {
    state.filterStatus = status;
  }
  const scope = params.get("scope");
  if (["all", "prod", "v2_only", "official", "non_official"].includes(scope)) {
    state.filterScope = scope;
  }
  const topic = params.get("topic");
  if (topic) state.filterTopic = topic;
  const subtopic = params.get("subtopic");
  if (subtopic) state.filterSubtopic = subtopic;
  const q = params.get("q");
  if (q !== null) {
    state.searchKeyword = q;
    const searchInput = document.getElementById("searchInput");
    if (searchInput) searchInput.value = q;
  }
  const sort = params.get("sort");
  if (["id_asc", "id_desc", "edited_desc", "added_desc", "added_asc"].includes(sort)) {
    state.sortBy = sort;
    const sortFilter = document.getElementById("sortFilter");
    if (sortFilter) sortFilter.value = sort;
  }
  const scopeSel = document.getElementById("scopeFilter");
  if (scopeSel) scopeSel.value = state.filterScope;
}

function buildCurrentFilterUrl() {
  const url = new URL(window.location.href);
  url.search = "";
  if (state.filterStatus !== "all") url.searchParams.set("status", state.filterStatus);
  if (state.filterScope !== "all") url.searchParams.set("scope", state.filterScope);
  if (state.filterTopic !== "all") url.searchParams.set("topic", state.filterTopic);
  if (state.filterSubtopic !== "all") url.searchParams.set("subtopic", state.filterSubtopic);
  if (state.searchKeyword.trim()) url.searchParams.set("q", state.searchKeyword.trim());
  if (state.sortBy !== "id_asc") url.searchParams.set("sort", state.sortBy);
  return url.toString();
}

// 核心筛选检索计算
function getFilteredQuestions() {
  const kw = state.searchKeyword.trim().toLowerCase();
  const startNum = parseIdNumber(state.filterIdStart);
  const endNum = parseIdNumber(state.filterIdEnd);

  const filtered = state.questions.filter((q) => {
    if (state.filterStatus !== "all" && q.status !== state.filterStatus) return false;

    // 线上范围筛选
    if (state.filterScope === "prod" && !state.prodIds.has(q.id)) return false;
    if (state.filterScope === "v2_only" && state.prodIds.has(q.id)) return false;
    if (state.filterScope === "official" && !OFFICIAL_TOPIC_SET.has(q.topic || "")) return false;
    if (state.filterScope === "non_official" && OFFICIAL_TOPIC_SET.has(q.topic || "")) return false;

    if (state.filterSource !== "all" && (q.source || "未知") !== state.filterSource) return false;
    if (state.filterAddedAt !== "all" && (q.addedAt || "未知") !== state.filterAddedAt) return false;
    if (state.filterTopic !== "all" && (q.topic || "未知") !== state.filterTopic) return false;
    if (state.filterSubtopic !== "all" && (q.subtopic || "未分节") !== state.filterSubtopic) return false;
    if (state.filterType !== "all" && (q.type || "未知") !== state.filterType) return false;

    if (state.filterDifficulty !== "all") {
      const qDiff = q.difficulty !== undefined && q.difficulty !== null ? String(q.difficulty) : "未知";
      if (qDiff !== state.filterDifficulty) return false;
    }

    if (startNum !== null || endNum !== null) {
      const qNum = parseIdNumber(q.id);
      if (qNum === null) return false;
      if (startNum !== null && qNum < startNum) return false;
      if (endNum !== null && qNum > endNum) return false;
    }

    if (state.filterNote === "has_note" && !hasNote(q)) return false;
    if (state.filterNote === "marked" && !isMarkedQuestion(q)) return false;
    if (state.filterNote === "has_feedback" && !(state.reviewFeedbacks[q.id] || "").trim()) return false;

    if (state.selectedTags.size > 0) {
      const qTags = new Set(q.tags || []);
      for (const reqTag of state.selectedTags) {
        if (!qTags.has(reqTag)) return false;
      }
    }

    if (kw) {
      const hit =
        (q.id || "").toLowerCase().includes(kw) ||
        (q.title || "").toLowerCase().includes(kw) ||
        (q.subtopic || "").toLowerCase().includes(kw) ||
        (q.stem || "").toLowerCase().includes(kw) ||
        (q.code || "").toLowerCase().includes(kw) ||
        (q.topic || "").toLowerCase().includes(kw) ||
        (q.explanation || "").toLowerCase().includes(kw) ||
        (q.editNote || "").toLowerCase().includes(kw) ||
        (q.source || "").toLowerCase().includes(kw) ||
        (state.reviewFeedbacks[q.id] || "").toLowerCase().includes(kw) ||
        (q.options || []).some(
          (opt) =>
            (opt.text || "").toLowerCase().includes(kw) ||
            (opt.hint || "").toLowerCase().includes(kw)
        );
      if (!hit) return false;
    }

    return true;
  });

  filtered.sort((a, b) => compareQuestions(a, b, state.sortBy));
  return filtered;
}

// 题库与标签数据加载主流程（始终拉取远端快照以比对是否有新推送）
async function loadData(forceClean = false) {
  const offlineBanner = document.getElementById("offlineBanner");
  const snapshotBanner = document.getElementById("snapshotUpdateBanner");
  if (snapshotBanner) snapshotBanner.style.display = "none";

  const cacheBust = `t=${Date.now()}`;
  let remoteQuestions = null;
  let remoteTags = null;

  // 1. 拉取远端最新快照 + tags + prod-ids
  try {
    const [resQ, resT, resP] = await Promise.all([
      fetch(`./data/questions.json?${cacheBust}`),
      fetch(`./data/tags.json?${cacheBust}`),
      fetch(`./data/prod-ids.json?${cacheBust}`).catch(() => null),
    ]);
    if (resQ.ok && resT.ok) {
      remoteQuestions = await resQ.json();
      remoteTags = await resT.json();
      state.remoteFingerprint = computeQuestionsFingerprint(remoteQuestions);
      state.remoteSnapshotMap = new Map(
        remoteQuestions.map((q) => [q.id, JSON.parse(JSON.stringify(q))])
      );
    }
    if (resP && resP.ok) {
      const pids = await resP.json();
      if (Array.isArray(pids)) {
        state.prodIds = new Set(pids);
      }
    }
  } catch (err) {
    console.warn("拉取 ./data/ 失败:", err);
  }

  // 2. 若非强制重载且存在本地草稿，先恢复草稿，同时比对远端是否有更新
  if (!forceClean) {
    const draft = loadDraftFromStorage();
    if (draft) {
      state.questions = draft.list;
      state.tags = remoteTags || state.tags;
      state.isDraftLoaded = true;
      state.draftTime = draft.meta ? draft.meta.updatedAt : null;
      state.draftBaseFingerprint = draft.meta ? draft.meta.baseFingerprint : null;
      state.reviewFeedbacks = (draft.meta && draft.meta.reviewFeedbacks) || {};
      updateDraftIndicator();

      if (
        remoteQuestions &&
        state.remoteFingerprint &&
        state.draftBaseFingerprint !== state.remoteFingerprint &&
        snapshotBanner
      ) {
        snapshotBanner.style.display = "flex";
        const desc = document.getElementById("snapshotUpdateDesc");
        if (desc) {
          desc.textContent = `线上最新快照共 ${remoteQuestions.length} 题（与你的浏览器旧草稿不一致）。如无需保留旧草稿，请点击右侧按钮一键切换。`;
        }
      }

      state.tagStats = computeTagStats(state.questions, state.tags);
      if (offlineBanner) offlineBanner.style.display = "none";
      updateHeaderStats();
      updateFeedbackBadge();
      renderActiveTagsBar();
      renderTagStatsGrid();
      renderQuestionList();
      showToast(`已从本地草稿恢复 (${state.questions.length} 题)`, "info");
      return;
    }
  }

  // 3. 使用远端最新快照
  if (remoteQuestions && remoteTags) {
    state.questions = remoteQuestions;
    state.tags = remoteTags;
    state.isDraftLoaded = false;
    state.draftTime = null;
    state.draftBaseFingerprint = state.remoteFingerprint;
    state.reviewFeedbacks = {};
    updateDraftIndicator();

    state.tagStats = computeTagStats(state.questions, state.tags);
    if (offlineBanner) offlineBanner.style.display = "none";
    updateHeaderStats();
    updateFeedbackBadge();
    renderActiveTagsBar();
    renderTagStatsGrid();
    renderQuestionList();
    showToast(`已载入最新线上快照 (共 ${state.questions.length} 题)`, "success");
  } else {
    if (offlineBanner) offlineBanner.style.display = "flex";
    showToast("无法自动加载题库快照，请从本地文件载入整库", "error");
  }
}

function updateHeaderStats() {
  if (typeof document === "undefined") return;
  const qList = state.questions;
  const total = qList.length;
  const verified = qList.filter((q) => q.status === "verified").length;
  const needsReview = qList.filter((q) => q.status === "needs_review").length;
  const draft = qList.filter((q) => q.status === "draft").length;

  const statAll = document.getElementById("statAll");
  const statVerified = document.getElementById("statVerified");
  const statNeedsReview = document.getElementById("statNeedsReview");
  const statDraft = document.getElementById("statDraft");

  if (statAll) statAll.textContent = `全部 ${total}`;
  if (statVerified) statVerified.textContent = `已通过 ${verified}`;
  if (statNeedsReview) statNeedsReview.textContent = `待重审 ${needsReview}`;
  if (statDraft) statDraft.textContent = `草稿 ${draft}`;

  document.querySelectorAll(".status-filter-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.status === state.filterStatus);
  });
  document.querySelectorAll(".stat-pill").forEach((pill) => {
    pill.classList.toggle("active", pill.dataset.status === state.filterStatus);
  });
}

function renderActiveTagsBar() {
  const bar = document.getElementById("activeTagsBar");
  const chipsContainer = document.getElementById("selectedTagChips");
  const countTip = document.getElementById("matchCountTip");
  if (!bar || !chipsContainer) return;

  chipsContainer.innerHTML = "";
  if (state.selectedTags.size === 0) {
    bar.style.display = "none";
    return;
  }

  bar.style.display = "flex";
  state.selectedTags.forEach((tagName) => {
    const chip = document.createElement("span");
    chip.className = "tag-chip";
    chip.innerHTML = `${escapeHtml(tagName)} <span class="tag-chip-remove" title="移除">✕</span>`;
    chip.querySelector(".tag-chip-remove").onclick = () => {
      state.selectedTags.delete(tagName);
      renderActiveTagsBar();
      renderTagStatsGrid();
      renderQuestionList();
    };
    chipsContainer.appendChild(chip);
  });

  if (countTip) {
    countTip.textContent = `当前组合筛选共匹配 ${getFilteredQuestions().length} 题`;
  }
}

function renderTagStatsGrid() {
  if (typeof document === "undefined") return;
  const grid = document.getElementById("tagStatsGrid");
  if (!grid) return;
  grid.innerHTML = "";

  const statsDoc = state.tagStats;
  if (!statsDoc || !statsDoc.tags) return;

  const tagList = statsDoc.tags;
  const tip = document.getElementById("tagSummaryTip");
  const deficitCount = tagList.filter((t) => t.deficit > 0).length;
  const overCount = tagList.filter((t) => t.deficit < 0).length;

  if (tip) {
    tip.textContent = `总题数: ${statsDoc.questionCount} | 标签命中: ${statsDoc.totalTagHits} | 欠频: ${deficitCount} | 超额: ${overCount}`;
  }

  tagList.forEach((t) => {
    const item = document.createElement("div");
    const isSelected = state.selectedTags.has(t.name);
    item.className = `tag-stat-item ${isSelected ? "selected" : ""}`;

    let deficitBadge = `<span class="tag-deficit-badge deficit-balanced">均衡 0.0</span>`;
    if (t.deficit > 0) {
      deficitBadge = `<span class="tag-deficit-badge deficit-need">欠 +${t.deficit} (补)</span>`;
    } else if (t.deficit < 0) {
      deficitBadge = `<span class="tag-deficit-badge deficit-over">超 ${t.deficit}</span>`;
    }

    item.innerHTML = `
      <div class="tag-stat-top">
        <div class="tag-name-wrap">
          <span class="tag-stat-name">${escapeHtml(t.name)}</span>
          <span class="tag-tier-badge tier-${t.tier || "common"}">${escapeHtml(t.tier || "common")}</span>
        </div>
        ${deficitBadge}
      </div>
      <div class="tag-stat-bottom">
        <span>实际题数: <b>${t.actualCount}</b> (权重 ${t.weight})</span>
        <span>期望题数: <b>${t.expectedShare}</b></span>
      </div>
    `;

    item.onclick = (e) => {
      if (e.ctrlKey || e.metaKey || state.selectedTags.size > 0) {
        if (state.selectedTags.has(t.name)) state.selectedTags.delete(t.name);
        else state.selectedTags.add(t.name);
      } else {
        if (state.selectedTags.has(t.name)) state.selectedTags.clear();
        else {
          state.selectedTags.clear();
          state.selectedTags.add(t.name);
        }
      }
      renderActiveTagsBar();
      renderTagStatsGrid();
      renderQuestionList();
    };
    grid.appendChild(item);
  });
}

// 渲染下拉筛选器
function renderScopeFilter() {
  const sel = document.getElementById("scopeFilter");
  if (!sel) return;
  const prodCnt = state.questions.filter((q) => state.prodIds.has(q.id)).length;
  const v2OnlyCnt = state.questions.length - prodCnt;
  const offCnt = state.questions.filter((q) => OFFICIAL_TOPIC_SET.has(q.topic || "")).length;
  const nonOffCnt = state.questions.length - offCnt;
  sel.innerHTML = `
    <option value="all">全部范围 (${state.questions.length})</option>
    <option value="prod">🌐 仅正式站 (${prodCnt})</option>
    <option value="v2_only">🧪 仅v2未上线 (${v2OnlyCnt})</option>
    <option value="official">📚 仅8个正式科目 (${offCnt})</option>
    <option value="non_official">⚠️ 非8科候选 (${nonOffCnt})</option>
  `;
  sel.value = state.filterScope;
}

function renderSourceFilter() {
  const sel = document.getElementById("sourceFilter");
  if (!sel) return;
  const counts = {};
  for (const q of state.questions) {
    const k = q.source || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterSource !== "all" && !counts[state.filterSource]) state.filterSource = "all";
  sel.innerHTML =
    `<option value="all">全部来源 (${state.questions.length})</option>` +
    Object.keys(counts)
      .sort()
      .map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]})</option>`)
      .join("");
  sel.value = state.filterSource;
}

function renderAddedAtFilter() {
  const sel = document.getElementById("addedAtFilter");
  if (!sel) return;
  const counts = {};
  for (const q of state.questions) {
    const k = q.addedAt || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterAddedAt !== "all" && !counts[state.filterAddedAt]) state.filterAddedAt = "all";
  const dates = Object.keys(counts)
    .filter((k) => k !== "未知")
    .sort((a, b) => b.localeCompare(a));
  if (counts["未知"]) dates.push("未知");
  sel.innerHTML =
    `<option value="all">全部日期 (${state.questions.length})</option>` +
    dates.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]})</option>`).join("");
  sel.value = state.filterAddedAt;
}

function renderTopicFilter() {
  const sel = document.getElementById("topicFilter");
  if (!sel) return;
  const counts = {};
  for (const q of state.questions) {
    const k = q.topic || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterTopic !== "all" && !counts[state.filterTopic]) state.filterTopic = "all";

  const officialOpts = OFFICIAL_TOPICS.filter((t) => counts[t]).map(
    (t) => `<option value="${escapeHtml(t)}">📚 ${escapeHtml(t)} (${counts[t]})</option>`
  );
  const otherOpts = Object.keys(counts)
    .filter((t) => !OFFICIAL_TOPIC_SET.has(t))
    .sort((a, b) => a.localeCompare(b, "zh-CN"))
    .map((t) => `<option value="${escapeHtml(t)}">⚠️ ${escapeHtml(t)} (${counts[t]})</option>`);

  sel.innerHTML =
    `<option value="all">全部科目 (${state.questions.length})</option>` +
    officialOpts.join("") +
    otherOpts.join("");
  sel.value = state.filterTopic;
}

function renderSubtopicFilter() {
  const sel = document.getElementById("subtopicFilter");
  if (!sel) return;
  const baseList =
    state.filterTopic === "all"
      ? state.questions
      : state.questions.filter((q) => (q.topic || "未知") === state.filterTopic);
  const counts = {};
  for (const q of baseList) {
    const k = (q.subtopic || "").trim() || "未分节";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterSubtopic !== "all" && !counts[state.filterSubtopic]) {
    state.filterSubtopic = "all";
  }

  const order = SUBTOPIC_ORDER[state.filterTopic] || [];
  const subs = Object.keys(counts).sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b, "zh-CN");
  });

  sel.innerHTML =
    `<option value="all">全部小节 (${baseList.length})</option>` +
    subs
      .map((k) => {
        const over = k !== "未分节" && counts[k] > 10 ? " ⚠️>10" : "";
        return `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]}${over})</option>`;
      })
      .join("");
  sel.value = state.filterSubtopic;
}

function renderTypeFilter() {
  const sel = document.getElementById("typeFilter");
  if (!sel) return;
  const counts = {};
  for (const q of state.questions) {
    const k = q.type || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterType !== "all" && !counts[state.filterType]) state.filterType = "all";
  const types = Object.keys(counts).sort((a, b) => a.localeCompare(b, "zh-CN"));
  sel.innerHTML =
    `<option value="all">全部题型 (${state.questions.length})</option>` +
    types.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]})</option>`).join("");
  sel.value = state.filterType;
}

function renderDifficultyFilter() {
  const sel = document.getElementById("difficultyFilter");
  if (!sel) return;
  const counts = {};
  for (const q of state.questions) {
    const k = q.difficulty !== undefined && q.difficulty !== null ? String(q.difficulty) : "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterDifficulty !== "all" && !counts[state.filterDifficulty]) state.filterDifficulty = "all";
  const diffs = Object.keys(counts).sort((a, b) => a.localeCompare(b));
  sel.innerHTML =
    `<option value="all">全部难度 (${state.questions.length})</option>` +
    diffs.map((k) => `<option value="${escapeHtml(k)}">难度 ${escapeHtml(k)} (${counts[k]})</option>`).join("");
  sel.value = state.filterDifficulty;
}

function renderNoteFilter() {
  const sel = document.getElementById("noteFilter");
  if (!sel) return;
  const hasNoteCount = state.questions.filter(hasNote).length;
  const markedCount = state.questions.filter(isMarkedQuestion).length;
  const fbCount = state.questions.filter((q) => (state.reviewFeedbacks[q.id] || "").trim()).length;
  sel.innerHTML = `
    <option value="all">全部备注 (${state.questions.length})</option>
    <option value="has_note">有改动备注 (${hasNoteCount})</option>
    <option value="has_feedback">有我的审阅意见 (${fbCount})</option>
    <option value="marked">标记题(重复/格式/多选) (${markedCount})</option>
  `;
  sel.value = state.filterNote;
}

function renderDropdownFilters() {
  if (typeof document === "undefined") return;
  renderScopeFilter();
  renderTopicFilter();
  renderSubtopicFilter();
  renderTypeFilter();
  renderDifficultyFilter();
  renderSourceFilter();
  renderAddedAtFilter();
  renderNoteFilter();
}

function updateBatchButton() {
  if (typeof document === "undefined") return;
  const btn = document.getElementById("btnBatchApprove");
  const count = state.selectedQuestionIds.size;
  if (btn) {
    btn.innerHTML = `✓ 批量通过 (${count})`;
    btn.disabled = count === 0;
  }
}

function renderQuestionList() {
  if (typeof document === "undefined") return;
  renderDropdownFilters();
  const container = document.getElementById("questionList");
  if (!container) return;
  container.innerHTML = "";

  const filtered = getFilteredQuestions();

  const resultCountText = document.getElementById("resultCountText");
  const filteredExportCount = document.getElementById("filteredExportCount");
  const importFilterCount = document.getElementById("importFilterCount");

  if (resultCountText) {
    resultCountText.textContent = `显示 ${filtered.length} / 共 ${state.questions.length} 题`;
  }
  if (filteredExportCount) filteredExportCount.textContent = String(filtered.length);
  if (importFilterCount) importFilterCount.textContent = String(filtered.length);

  updateBatchButton();
  updateFeedbackBadge();

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="card-panel" style="text-align: center; color: var(--muted); padding: 40px 20px;">
        🔍 没有匹配到符合条件的题目
      </div>
    `;
    return;
  }

  filtered.forEach((q) => {
    const isSelected = state.selectedQuestionIds.has(q.id);
    const inProd = state.prodIds.has(q.id);
    const myFeedback = (state.reviewFeedbacks[q.id] || "").trim();
    const card = document.createElement("div");
    card.className = `q-card status-${q.status} ${isSelected ? "selected" : ""}`;
    card.id = `qcard-${q.id}`;

    let statusBadgeText = "已通过 verified";
    if (q.status === "needs_review") statusBadgeText = "待重审 needs_review";
    if (q.status === "draft") statusBadgeText = "草稿 draft";

    const scopeBadgeHtml = inProd
      ? `<span class="badge badge-prod" title="当前已上线正式站">🌐 正式站</span>`
      : `<span class="badge badge-v2-only" title="仅在 v2 审查库，尚未合入正式站">🧪 仅v2</span>`;

    const tagsHtml = (q.tags || [])
      .map((t) => `<span class="badge badge-tag">${escapeHtml(t)}</span>`)
      .join(" ");

    const reviewAlertHtml =
      q.status === "needs_review"
        ? `<div class="review-alert"><span>⚠️ <b>待审查：</b>该题已修订，核对选项与解析无误后点击右下角「审核通过」，有问题可点「留意见/退回」。</span></div>`
        : "";

    const editNoteHtml = q.editNote
      ? `<div class="edit-note-bar">📝 <b>改动备注:</b> ${escapeHtml(q.editNote)}</div>`
      : "";

    const feedbackBarHtml = myFeedback
      ? `<div class="review-feedback-bar">💬 <b>我的审阅意见:</b> ${escapeHtml(myFeedback)}</div>`
      : "";

    const tLen = titleCharLen(q.title);
    const titleHtml = q.title
      ? `<div class="q-title-line">
           <span>📌 ${escapeHtml(q.title)}</span>
           ${tLen > 14 ? `<span class="q-title-len-warn">超14字(${tLen})</span>` : ""}
         </div>`
      : `<div class="q-title-line"><span class="q-title-len-warn">缺少短标题 title</span></div>`;

    const optionsHtml = (q.options || [])
      .map((opt) => {
        const isCorrect = opt.key === q.answer;
        return `
          <div class="opt-card ${isCorrect ? "correct" : ""}">
            <div class="opt-letter">${escapeHtml(opt.key)}</div>
            <div class="opt-content">
              <div class="opt-text">${escapeHtml(opt.text)} ${
                isCorrect
                  ? '<b style="color:var(--emerald);font-size:12px;margin-left:6px;">[正确答案 ✓]</b>'
                  : ""
              }</div>
              ${opt.hint ? `<div class="opt-hint">💡 提示: ${escapeHtml(opt.hint)}</div>` : ""}
            </div>
          </div>
        `;
      })
      .join("");

    const correctOpt = (q.options || []).find((o) => o.key === q.answer);
    const correctOptText = correctOpt ? correctOpt.text : "";

    card.innerHTML = `
      <div class="q-header">
        <div class="q-meta-left">
          <label class="q-checkbox-label" title="选择本题进行批量操作">
            <input type="checkbox" class="q-card-checkbox" data-qid="${escapeHtml(q.id)}" ${isSelected ? "checked" : ""}>
          </label>
          <span class="q-id">${escapeHtml(q.id)}</span>
          ${scopeBadgeHtml}
          <span class="badge badge-status-${q.status}">${statusBadgeText}</span>
          ${q.topic ? `<span class="badge badge-topic">${escapeHtml(q.topic)}</span>` : ""}
          ${q.subtopic ? `<span class="badge badge-subtopic">📑 ${escapeHtml(q.subtopic)}</span>` : ""}
          ${tagsHtml}
          ${q.type ? `<span class="badge badge-type">${escapeHtml(q.type)}</span>` : ""}
          ${q.difficulty ? `<span class="badge badge-diff">难度 ${escapeHtml(q.difficulty)}</span>` : ""}
          <span class="badge badge-rev">${q.revised ? `r${q.revision} · 曾改动` : `r${q.revision || 0}`}</span>
        </div>
        <div class="q-meta-right">
          <span class="badge badge-source" title="来源">📥 ${escapeHtml(q.source || "未知")}</span>
          <span class="badge badge-added" title="入库日期">🗓 ${escapeHtml(q.addedAt || "未知")}</span>
          ${q.lastEditedAt ? `改动: ${formatTime(q.lastEditedAt)}` : ""}
        </div>
      </div>

      ${reviewAlertHtml}
      ${editNoteHtml}
      ${feedbackBarHtml}

      <div class="q-body">
        ${titleHtml}
        <div class="q-stem">${escapeHtml(q.stem)}</div>
        ${q.code ? `<pre class="code-block">${escapeHtml(q.code)}</pre>` : ""}
        <div class="options-grid">
          ${optionsHtml}
        </div>
        ${
          q.explanation
            ? `<div class="explanation-box">
                 <div class="explanation-title">📖 解析说明</div>
                 <div>${escapeHtml(q.explanation)}</div>
               </div>`
            : ""
        }
        <div class="answer-summary-bar">
          <span>✅ 标称正确答案：<b>${escapeHtml(q.answer)}</b>（${escapeHtml(correctOptText)}）</span>
          <span style="color:var(--muted);font-size:12px;">已由本地 Python 3.12 沙箱脚本核验</span>
        </div>
      </div>

      <div class="q-footer">
        <button class="btn btn-sm btn-copy-card-code" data-qid="${escapeHtml(q.id)}" title="复制本题 Python 代码">
          📋 复制代码
        </button>
        <button class="btn btn-sm btn-feedback-card ${myFeedback ? "btn-feedback-has" : ""}" data-qid="${escapeHtml(q.id)}" title="记录修改意见，稍后一键复制发给 AI">
          💬 ${myFeedback ? "修改意见" : "留意见/退回"}
        </button>
        <button class="btn btn-sm btn-primary btn-edit-card" data-qid="${escapeHtml(q.id)}">
          ✏️ 原地编辑
        </button>
        ${
          q.status !== "verified"
            ? `<button class="btn btn-sm btn-success btn-approve-card" data-qid="${escapeHtml(q.id)}">✓ 审核通过</button>`
            : ""
        }
      </div>
    `;

    container.appendChild(card);
  });
}

function handleBatchApprove() {
  if (state.selectedQuestionIds.size === 0) {
    showToast("请先选择题目", "info");
    return;
  }
  const selectedTargets = state.questions.filter((q) => state.selectedQuestionIds.has(q.id));
  if (selectedTargets.length === 0) return;

  const count = selectedTargets.length;
  const ok =
    typeof confirm !== "undefined"
      ? confirm(`确认将选中的 ${count} 道题目审核通过吗？\n（状态将变更为 verified，随后可点击「复制审核反馈发给AI」通知合入）`)
      : true;
  if (!ok) return;

  selectedTargets.forEach((q) => {
    q.status = "verified";
    delete state.reviewFeedbacks[q.id];
  });

  state.selectedQuestionIds.clear();
  saveDraftToStorage();
  state.tagStats = computeTagStats(state.questions, state.tags);
  updateHeaderStats();
  renderTagStatsGrid();
  renderQuestionList();
  showToast(`已批量审核通过 ${count} 道题目！`, "success");
}

function setupFilterEvents() {
  const headerStats = document.getElementById("headerStats");
  if (headerStats) {
    headerStats.onclick = (e) => {
      const pill = e.target.closest(".stat-pill");
      if (!pill) return;
      state.filterStatus = pill.dataset.status;
      updateHeaderStats();
      renderQuestionList();
    };
  }

  document.querySelectorAll(".status-filter-btn").forEach((btn) => {
    btn.onclick = () => {
      state.filterStatus = btn.dataset.status;
      updateHeaderStats();
      renderQuestionList();
    };
  });

  const scopeFilter = document.getElementById("scopeFilter");
  if (scopeFilter) {
    scopeFilter.onchange = () => {
      state.filterScope = scopeFilter.value;
      renderQuestionList();
    };
  }

  const searchInput = document.getElementById("searchInput");
  if (searchInput) {
    searchInput.oninput = (e) => {
      state.searchKeyword = e.target.value;
      renderQuestionList();
      renderActiveTagsBar();
    };
  }

  const bindSelect = (id, key, extraFn) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.onchange = () => {
      state[key] = el.value;
      if (extraFn) extraFn();
      renderQuestionList();
    };
  };

  bindSelect("sourceFilter", "filterSource");
  bindSelect("addedAtFilter", "filterAddedAt");
  bindSelect("topicFilter", "filterTopic", () => {
    state.filterSubtopic = "all";
  });
  bindSelect("subtopicFilter", "filterSubtopic");
  bindSelect("typeFilter", "filterType");
  bindSelect("difficultyFilter", "filterDifficulty");
  bindSelect("noteFilter", "filterNote");
  bindSelect("sortFilter", "sortBy");

  const idStartInput = document.getElementById("idRangeStart");
  const idEndInput = document.getElementById("idRangeEnd");
  if (idStartInput) {
    idStartInput.oninput = (e) => {
      state.filterIdStart = e.target.value;
      renderQuestionList();
    };
  }
  if (idEndInput) {
    idEndInput.oninput = (e) => {
      state.filterIdEnd = e.target.value;
      renderQuestionList();
    };
  }

  const btnSelectAll = document.getElementById("btnSelectAllFiltered");
  if (btnSelectAll) {
    btnSelectAll.onclick = () => {
      const filtered = getFilteredQuestions();
      if (filtered.length === 0) {
        showToast("当前筛选结果为空", "info");
        return;
      }
      filtered.forEach((q) => state.selectedQuestionIds.add(q.id));
      renderQuestionList();
      showToast(`已选中当前筛选的 ${filtered.length} 道题目`, "info");
    };
  }

  const btnClearSel = document.getElementById("btnClearSelection");
  if (btnClearSel) {
    btnClearSel.onclick = () => {
      state.selectedQuestionIds.clear();
      renderQuestionList();
      showToast("已清空选择", "info");
    };
  }

  const btnBatch = document.getElementById("btnBatchApprove");
  if (btnBatch) btnBatch.onclick = handleBatchApprove;

  // 一键复制审核反馈发给 AI
  const btnCopyFeedback = document.getElementById("btnCopyReviewFeedback");
  if (btnCopyFeedback) {
    btnCopyFeedback.onclick = () => {
      const { approved, feedbacks, edited } = collectReviewDecisions();
      if (approved.length === 0 && feedbacks.length === 0 && edited.length === 0) {
        showToast("你还没有点审核通过、留意见或编辑任何题目哦", "info");
        return;
      }
      const lines = ["【PyDrill 审查台审核反馈】"];
      if (approved.length > 0) {
        lines.push(`✅ 审核通过 verified (${approved.length}题)：${approved.join(", ")}`);
      }
      if (feedbacks.length > 0) {
        lines.push(`💬 需按意见修改 (${feedbacks.length}题)：`);
        feedbacks.forEach((f) => {
          lines.push(`- ${f.id}${f.title ? `（${f.title}）` : ""}：${f.note}`);
        });
      }
      if (edited.length > 0) {
        lines.push(`✏️ 网页原地编辑过 (${edited.length}题，请配合导出的JSON同步)：`);
        edited.forEach((e) => {
          lines.push(`- ${e.id}${e.title ? `（${e.title}）` : ""}${e.editNote ? `：${e.editNote}` : ""}`);
        });
      }
      copyTextToClipboard(lines.join("\n"), "审核反馈已复制！直接粘贴到聊天框发给我即可");
    };
  }

  const btnCopyLink = document.getElementById("btnCopyFilterLink");
  if (btnCopyLink) {
    btnCopyLink.onclick = () => {
      copyTextToClipboard(buildCurrentFilterUrl(), "当前筛选直达链接已复制！");
    };
  }

  const btnReset = document.getElementById("btnResetAllFilters");
  if (btnReset) {
    btnReset.onclick = () => {
      state.filterStatus = "all";
      state.filterScope = "all";
      state.filterSource = "all";
      state.filterAddedAt = "all";
      state.filterTopic = "all";
      state.filterSubtopic = "all";
      state.filterType = "all";
      state.filterDifficulty = "all";
      state.filterIdStart = "";
      state.filterIdEnd = "";
      state.filterNote = "all";
      state.sortBy = "id_asc";
      state.selectedTags.clear();
      state.searchKeyword = "";
      state.selectedQuestionIds.clear();

      if (searchInput) searchInput.value = "";
      if (idStartInput) idStartInput.value = "";
      if (idEndInput) idEndInput.value = "";
      const sortFilter = document.getElementById("sortFilter");
      if (sortFilter) sortFilter.value = "id_asc";

      updateHeaderStats();
      renderActiveTagsBar();
      renderTagStatsGrid();
      renderDropdownFilters();
      renderQuestionList();
      showToast("已重置所有筛选条件", "info");
    };
  }

  const btnClearTag = document.getElementById("btnClearTagFilter");
  if (btnClearTag) {
    btnClearTag.onclick = () => {
      state.selectedTags.clear();
      renderActiveTagsBar();
      renderTagStatsGrid();
      renderQuestionList();
    };
  }

  let tagPanelVisible = false;
  const btnToggleTagPanel = document.getElementById("btnToggleTagPanel");
  const tagPanelBody = document.getElementById("tagPanelBody");
  const tagPanelArrow = document.getElementById("tagPanelArrow");
  if (btnToggleTagPanel && tagPanelBody && tagPanelArrow) {
    btnToggleTagPanel.onclick = () => {
      tagPanelVisible = !tagPanelVisible;
      tagPanelBody.style.display = tagPanelVisible ? "block" : "none";
      tagPanelArrow.textContent = tagPanelVisible ? "▼" : "▶";
    };
  }
}

async function copyTextToClipboard(text, successMsg = "已复制到剪贴板！") {
  if (!text) {
    showToast("没有可复制的内容", "info");
    return;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      showToast(successMsg, "success");
      return;
    }
  } catch (err) {
    console.warn("navigator.clipboard 失败，尝试 fallback:", err);
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    const ok = document.execCommand("copy");
    showToast(ok ? successMsg : "复制失败，请手动复制", ok ? "success" : "error");
  } catch (e) {
    showToast("复制失败，请手动复制", "error");
  } finally {
    ta.remove();
  }
}

function handleApprove(qid) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q) return;

  q.status = "verified";
  delete state.reviewFeedbacks[qid];

  saveDraftToStorage();
  state.tagStats = computeTagStats(state.questions, state.tags);
  updateHeaderStats();
  renderTagStatsGrid();
  renderQuestionList();
  showToast(`题目 ${qid} 已标记为审核通过 (verified)`, "success");
}

function renderEditTagSelector() {
  const box = document.getElementById("editTagSelector");
  const tip = document.getElementById("editTagCountTip");
  if (!box) return;
  box.innerHTML = "";

  const count = state.editSelectedTags.size;
  if (tip) {
    tip.textContent = `已选 ${count} 个 (规则: 1–2 个)`;
    tip.style.color = count >= 1 && count <= 2 ? "var(--emerald)" : "var(--rose)";
  }

  state.tags.forEach((t) => {
    const chip = document.createElement("span");
    const isChecked = state.editSelectedTags.has(t.name);
    chip.className = `tag-select-chip ${isChecked ? "checked" : ""}`;
    chip.textContent = t.name;
    chip.onclick = () => {
      if (state.editSelectedTags.has(t.name)) {
        state.editSelectedTags.delete(t.name);
      } else {
        if (state.editSelectedTags.size >= 2) {
          showToast("每题标签最多选 2 个", "error");
          return;
        }
        state.editSelectedTags.add(t.name);
      }
      renderEditTagSelector();
    };
    box.appendChild(chip);
  });
}

function updateEditSubtopicDatalist(topicName) {
  const dl = document.getElementById("subtopicDatalist");
  if (!dl) return;
  const subs = SUBTOPIC_ORDER[topicName] || [];
  dl.innerHTML = subs.map((s) => `<option value="${escapeHtml(s)}"></option>`).join("");
}

function updateEditTitleLenTip() {
  const input = document.getElementById("editTitle");
  const tip = document.getElementById("editTitleLenTip");
  if (!input || !tip) return;
  const len = titleCharLen(input.value);
  tip.textContent = `${len}/14`;
  tip.style.color = len > 0 && len <= 14 ? "var(--emerald)" : "var(--rose)";
}

function handleOpenEdit(qid) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q) return;

  state.editingQuestion = JSON.parse(JSON.stringify(q));
  state.editSelectedTags = new Set(q.tags || []);

  const topicDl = document.getElementById("topicDatalist");
  if (topicDl) {
    topicDl.innerHTML = OFFICIAL_TOPICS.map((t) => `<option value="${escapeHtml(t)}"></option>`).join("");
  }

  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v;
  };
  setVal("editQid", q.id);
  setVal("editTitle", q.title || "");
  setVal("editTopic", q.topic || "");
  setVal("editSubtopic", q.subtopic || "");
  setVal("editType", q.type || "");
  setVal("editDifficulty", q.difficulty !== undefined && q.difficulty !== null ? String(q.difficulty) : "");
  setVal("editAnimationId", q.animationId || "");
  setVal("editStem", q.stem || "");
  setVal("editCode", q.code || "");
  setVal("editExplanation", q.explanation || "");
  setVal("editNote", q.editNote || "");

  updateEditSubtopicDatalist(q.topic || "");
  updateEditTitleLenTip();

  ["A", "B", "C", "D"].forEach((letter) => {
    const opt = (q.options || []).find((o) => o.key === letter) || { text: "", hint: "" };
    setVal(`editOptText${letter}`, opt.text || "");
    setVal(`editOptHint${letter}`, opt.hint || "");
  });

  const answerRadio = document.querySelector(`input[name="editAnswer"][value="${q.answer}"]`);
  if (answerRadio) answerRadio.checked = true;

  renderEditTagSelector();
  const editModal = document.getElementById("editModal");
  if (editModal) editModal.style.display = "flex";
}

function handleSaveEdit() {
  const qid = document.getElementById("editQid")?.value;
  const qIndex = state.questions.findIndex((x) => x.id === qid);
  if (qIndex === -1) {
    showToast("未找到原题目数据", "error");
    return;
  }
  const originalQ = state.questions[qIndex];

  const title = document.getElementById("editTitle")?.value.trim() || "";
  if (!title) {
    showToast("短标题 title 不能为空", "error");
    return;
  }
  if (titleCharLen(title) > 14) {
    showToast(`短标题超过 14 字（当前 ${titleCharLen(title)} 字）`, "error");
    return;
  }

  const tags = Array.from(state.editSelectedTags);
  if (tags.length < 1 || tags.length > 2) {
    showToast("知识点标签必须选择 1–2 个", "error");
    return;
  }
  const validTagNames = new Set(state.tags.map((t) => t.name));
  for (const t of tags) {
    if (!validTagNames.has(t)) {
      showToast(`标签【${t}】不在 tags.json 允许列表中`, "error");
      return;
    }
  }

  const stem = document.getElementById("editStem")?.value.trim() || "";
  if (!stem) {
    showToast("题干内容不能为空", "error");
    return;
  }

  const options = [];
  for (const letter of ["A", "B", "C", "D"]) {
    const text = document.getElementById(`editOptText${letter}`)?.value.trim() || "";
    const hint = document.getElementById(`editOptHint${letter}`)?.value.trim() || "";
    if (!text) {
      showToast(`选项 ${letter} 文本不能为空`, "error");
      return;
    }
    options.push({ key: letter, text, hint });
  }

  const answerRadio = document.querySelector('input[name="editAnswer"]:checked');
  if (!answerRadio) {
    showToast("必须指定唯一正确答案 (A/B/C/D)", "error");
    return;
  }

  const diffRaw = document.getElementById("editDifficulty")?.value;
  const diffVal = diffRaw ? Number(diffRaw) : undefined;
  const typeVal = document.getElementById("editType")?.value || undefined;
  const subtopicVal = document.getElementById("editSubtopic")?.value.trim() || undefined;

  const currentRevision = Number(originalQ.revision) || 0;
  const updatedQuestion = {
    ...originalQ,
    title,
    topic: document.getElementById("editTopic")?.value.trim() || "",
    subtopic: subtopicVal,
    type: typeVal,
    difficulty: diffVal,
    animationId: document.getElementById("editAnimationId")?.value.trim() || null,
    tags,
    stem,
    code: document.getElementById("editCode")?.value || "",
    options,
    answer: answerRadio.value,
    explanation: document.getElementById("editExplanation")?.value.trim() || "",
    editNote: document.getElementById("editNote")?.value.trim() || "",
    status: "needs_review",
    revised: true,
    revision: currentRevision + 1,
    lastEditedAt: new Date().toISOString(),
  };

  state.questions[qIndex] = updatedQuestion;
  saveDraftToStorage();
  state.tagStats = computeTagStats(state.questions, state.tags);

  const editModal = document.getElementById("editModal");
  if (editModal) editModal.style.display = "none";

  updateHeaderStats();
  renderTagStatsGrid();
  renderQuestionList();
  showToast(`题目 ${qid} 已保存（版本 r${updatedQuestion.revision}，状态 needs_review）`, "success");
}

// 快捷留意见弹窗逻辑
function handleOpenFeedbackModal(qid) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q) return;
  state.feedbackTargetQid = qid;
  const titleEl = document.getElementById("feedbackModalTitle");
  if (titleEl) titleEl.textContent = `💬 留意见 / 退回：${qid}${q.title ? `（${q.title}）` : ""}`;
  const input = document.getElementById("feedbackInput");
  if (input) input.value = state.reviewFeedbacks[qid] || "";
  const modal = document.getElementById("feedbackModal");
  if (modal) modal.style.display = "flex";
}

function setupFeedbackModalEvents() {
  const modal = document.getElementById("feedbackModal");
  const input = document.getElementById("feedbackInput");
  const close = () => {
    if (modal) modal.style.display = "none";
    state.feedbackTargetQid = null;
  };
  const btnClose = document.getElementById("btnCloseFeedbackModal");
  const btnCancel = document.getElementById("btnCancelFeedback");
  const btnClear = document.getElementById("btnClearFeedback");
  const btnSave = document.getElementById("btnSaveFeedback");

  if (btnClose) btnClose.onclick = close;
  if (btnCancel) btnCancel.onclick = close;

  const chips = document.getElementById("quickFeedbackChips");
  if (chips && input) {
    chips.onclick = (e) => {
      const chip = e.target.closest(".quick-chip");
      if (!chip) return;
      const text = chip.dataset.text || "";
      input.value = input.value.trim() ? `${input.value.trim()}；${text}` : text;
      input.focus();
    };
  }

  if (btnClear) {
    btnClear.onclick = () => {
      if (state.feedbackTargetQid) {
        delete state.reviewFeedbacks[state.feedbackTargetQid];
        saveDraftToStorage();
        renderQuestionList();
        showToast("已清空该题意见", "info");
      }
      close();
    };
  }

  if (btnSave) {
    btnSave.onclick = () => {
      const qid = state.feedbackTargetQid;
      if (!qid || !input) return;
      const text = input.value.trim();
      if (!text) {
        delete state.reviewFeedbacks[qid];
      } else {
        state.reviewFeedbacks[qid] = text;
        const q = state.questions.find((x) => x.id === qid);
        if (q && q.status === "verified") {
          q.status = "needs_review";
        }
      }
      saveDraftToStorage();
      updateHeaderStats();
      renderQuestionList();
      showToast(`已记录 ${qid} 的审阅意见`, "success");
      close();
    };
  }
}

function setupEditModalEvents() {
  const editModal = document.getElementById("editModal");
  const btnClose = document.getElementById("btnCloseEditModal");
  const btnCancel = document.getElementById("btnCancelEdit");
  const btnSave = document.getElementById("btnSaveEdit");
  const btnCopyModalCode = document.getElementById("btnCopyCodeInModal");
  const editTitle = document.getElementById("editTitle");
  const editTopic = document.getElementById("editTopic");

  if (btnClose) btnClose.onclick = () => { if (editModal) editModal.style.display = "none"; };
  if (btnCancel) btnCancel.onclick = () => { if (editModal) editModal.style.display = "none"; };
  if (btnSave) btnSave.onclick = handleSaveEdit;
  if (editTitle) editTitle.oninput = updateEditTitleLenTip;
  if (editTopic) editTopic.oninput = (e) => updateEditSubtopicDatalist(e.target.value.trim());

  if (btnCopyModalCode) {
    btnCopyModalCode.onclick = () => {
      const codeVal = document.getElementById("editCode")?.value || "";
      copyTextToClipboard(codeVal, "编辑器代码已复制到剪贴板！");
    };
  }

  const questionList = document.getElementById("questionList");
  if (questionList) {
    questionList.addEventListener("change", (e) => {
      const chk = e.target.closest(".q-card-checkbox");
      if (chk) {
        const qid = chk.dataset.qid;
        if (chk.checked) state.selectedQuestionIds.add(qid);
        else state.selectedQuestionIds.delete(qid);
        const card = document.getElementById(`qcard-${qid}`);
        if (card) card.classList.toggle("selected", chk.checked);
        updateBatchButton();
      }
    });

    questionList.onclick = (e) => {
      const copyBtn = e.target.closest(".btn-copy-card-code");
      if (copyBtn) {
        const q = state.questions.find((x) => x.id === copyBtn.dataset.qid);
        if (q) copyTextToClipboard(q.code || "", `题目 ${q.id} 的代码已复制！`);
        return;
      }
      const fbBtn = e.target.closest(".btn-feedback-card");
      if (fbBtn) {
        handleOpenFeedbackModal(fbBtn.dataset.qid);
        return;
      }
      const editBtn = e.target.closest(".btn-edit-card");
      if (editBtn) {
        handleOpenEdit(editBtn.dataset.qid);
        return;
      }
      const approveBtn = e.target.closest(".btn-approve-card");
      if (approveBtn) {
        handleApprove(approveBtn.dataset.qid);
        return;
      }
    };
  }
}

function getExportDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

function downloadJson(data, filename) {
  const jsonStr = JSON.stringify(data, null, 2);
  const blob = new Blob([jsonStr], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 600);
}

function setupExportEvents() {
  const btnExportFiltered = document.getElementById("btnExportFiltered");
  if (btnExportFiltered) {
    btnExportFiltered.onclick = () => {
      const filtered = getFilteredQuestions();
      if (filtered.length === 0) {
        showToast("当前筛选结果为空，无题目可导出", "error");
        return;
      }
      const filename = `pydrill-filtered-${getExportDateString()}.json`;
      downloadJson(filtered, filename);
      showToast(`已导出当前筛选结果 (${filtered.length} 题)`, "success");
    };
  }

  const handleExportFull = () => {
    if (state.questions.length === 0) {
      showToast("题库为空，无数据可导出", "error");
      return;
    }
    const filename = `pydrill-questions-full-${getExportDateString()}.json`;
    downloadJson(state.questions, filename);
    showToast(`已导出整库 (${state.questions.length} 题)`, "success");
  };

  const btnExportFull = document.getElementById("btnExportFull");
  const btnExportFullToolbar = document.getElementById("btnExportFullToolbar");
  if (btnExportFull) btnExportFull.onclick = handleExportFull;
  if (btnExportFullToolbar) btnExportFullToolbar.onclick = handleExportFull;
}

function validateQuestionItem(item, validTagNames) {
  if (!item || typeof item !== "object") return { valid: false, reason: "题目不是有效对象" };
  if (!item.id || typeof item.id !== "string") return { valid: false, reason: "缺少有效题号 id" };
  if (!item.stem || typeof item.stem !== "string") return { valid: false, reason: "缺少题干 stem" };
  if (!Array.isArray(item.options) || item.options.length !== 4) {
    return { valid: false, reason: "选项 options 必须包含 4 个选项" };
  }
  const keys = item.options.map((o) => o.key);
  if (!["A", "B", "C", "D"].every((k) => keys.includes(k))) {
    return { valid: false, reason: "选项 key 必须完整覆盖 A, B, C, D" };
  }
  if (!["A", "B", "C", "D"].includes(item.answer)) {
    return { valid: false, reason: "正确答案 answer 必须为 A, B, C, D 之一" };
  }
  if (!Array.isArray(item.tags) || item.tags.length < 1 || item.tags.length > 2) {
    return { valid: false, reason: "知识点标签 tags 数量必须为 1–2 个" };
  }
  if (validTagNames && validTagNames.size > 0) {
    for (const t of item.tags) {
      if (!validTagNames.has(t)) return { valid: false, reason: `标签【${t}】不在 tags.json 中` };
    }
  }
  return { valid: true };
}

function setupImportEvents() {
  const importModal = document.getElementById("importModal");
  const btnOpen = document.getElementById("btnOpenImportModal");
  const btnClose = document.getElementById("btnCloseImportModal");
  const btnCancel = document.getElementById("btnCancelImport");
  const fileInput = document.getElementById("importFileInput");
  const fileSummary = document.getElementById("importFileSummary");
  const btnExecute = document.getElementById("btnExecuteImport");
  const reportBox = document.getElementById("importReportBox");
  const localFileInput = document.getElementById("localFileInput");

  if (btnOpen) {
    btnOpen.onclick = () => {
      state.pendingImportData = null;
      if (fileInput) fileInput.value = "";
      if (fileSummary) {
        fileSummary.innerHTML = "请选择包含题目数组的 <code>.json</code> 文件 (如 questions.json、导出文件)";
      }
      if (btnExecute) btnExecute.disabled = true;
      if (reportBox) {
        reportBox.style.display = "none";
        reportBox.innerHTML = "";
      }
      const countEl = document.getElementById("importFilterCount");
      if (countEl) countEl.textContent = String(getFilteredQuestions().length);
      if (importModal) importModal.style.display = "flex";
    };
  }

  const closeImportModal = () => {
    if (importModal) importModal.style.display = "none";
    state.pendingImportData = null;
  };
  if (btnClose) btnClose.onclick = closeImportModal;
  if (btnCancel) btnCancel.onclick = closeImportModal;

  if (fileInput) {
    fileInput.onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const parsed = JSON.parse(event.target.result);
          if (!Array.isArray(parsed)) throw new Error("JSON 根层级必须为题目数组 (Array)");
          state.pendingImportData = parsed;
          if (fileSummary) {
            fileSummary.innerHTML = `✅ 已解析文件: <b>${escapeHtml(file.name)}</b> (共 <b>${parsed.length}</b> 题)`;
            fileSummary.style.color = "var(--emerald)";
          }
          if (btnExecute) btnExecute.disabled = false;
        } catch (err) {
          state.pendingImportData = null;
          if (fileSummary) {
            fileSummary.innerHTML = `❌ 文件解析失败: ${escapeHtml(err.message)}`;
            fileSummary.style.color = "var(--rose)";
          }
          if (btnExecute) btnExecute.disabled = true;
        }
      };
      reader.readAsText(file, "utf-8");
    };
  }

  if (btnExecute) {
    btnExecute.onclick = () => {
      const importList = state.pendingImportData;
      if (!Array.isArray(importList) || importList.length === 0) return;

      const mode = document.querySelector('input[name="importMode"]:checked')?.value || "merge_full";
      const validTagNames = new Set(state.tags.map((t) => t.name));
      const currentFilteredIds = new Set(getFilteredQuestions().map((q) => q.id));

      let updatedCount = 0;
      let addedCount = 0;
      let skippedCount = 0;
      const invalidItems = [];

      const qIndexMap = new Map(state.questions.map((q, idx) => [q.id, idx]));

      importList.forEach((rawItem, i) => {
        const valRes = validateQuestionItem(rawItem, validTagNames);
        if (!valRes.valid) {
          invalidItems.push({ index: i + 1, id: rawItem?.id || "未知", reason: valRes.reason });
          return;
        }
        const qid = rawItem.id;
        if (mode === "merge_filtered") {
          if (currentFilteredIds.has(qid) && qIndexMap.has(qid)) {
            state.questions[qIndexMap.get(qid)] = rawItem;
            updatedCount++;
          } else {
            skippedCount++;
          }
        } else {
          if (qIndexMap.has(qid)) {
            state.questions[qIndexMap.get(qid)] = rawItem;
            updatedCount++;
          } else {
            state.questions.push(rawItem);
            qIndexMap.set(qid, state.questions.length - 1);
            addedCount++;
          }
        }
      });

      saveDraftToStorage();
      state.tagStats = computeTagStats(state.questions, state.tags);
      updateHeaderStats();
      renderTagStatsGrid();
      renderActiveTagsBar();
      renderQuestionList();

      if (reportBox) {
        reportBox.style.display = "block";
        reportBox.innerHTML = `
          <div style="font-size: 13.5px; font-weight: 600; margin-bottom: 6px;">🎉 导入完成</div>
          <div style="font-size: 13px; color: var(--ink-secondary); line-height: 1.6;">
            • 覆盖更新: <b>${updatedCount}</b> 题 · 新增追加: <b>${addedCount}</b> 题 · 跳过: <b>${skippedCount}</b> 题 · 整库: <b>${state.questions.length}</b> 题
          </div>
          ${
            invalidItems.length > 0
              ? `<div style="margin-top:6px;color:var(--rose);font-size:12px;">⚠️ 跳过不合法 (${invalidItems.length}): ${invalidItems.map((x) => `${x.id}(${escapeHtml(x.reason)})`).join("、")}</div>`
              : ""
          }
        `;
      }
      showToast(`导入成功：更新 ${updatedCount} 题，新增 ${addedCount} 题`, "success");
    };
  }

  if (localFileInput) {
    localFileInput.onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (event) => {
        try {
          const parsed = JSON.parse(event.target.result);
          if (!Array.isArray(parsed)) throw new Error("JSON 必须为题目数组");
          state.questions = parsed;
          saveDraftToStorage();
          try {
            const resTags = await fetch(`./data/tags.json?t=${Date.now()}`);
            if (resTags.ok) state.tags = await resTags.json();
          } catch {}
          state.tagStats = computeTagStats(state.questions, state.tags);
          const offlineBanner = document.getElementById("offlineBanner");
          if (offlineBanner) offlineBanner.style.display = "none";
          updateHeaderStats();
          renderActiveTagsBar();
          renderTagStatsGrid();
          renderQuestionList();
          showToast(`已从本地文件加载整库 (${state.questions.length} 题)`, "success");
        } catch (err) {
          showToast(`解析失败: ${err.message}`, "error");
        }
      };
      reader.readAsText(file, "utf-8");
    };
  }
}

function setupHeaderActions() {
  const btnClearDraft = document.getElementById("btnClearDraft");
  if (btnClearDraft) {
    btnClearDraft.onclick = () => {
      if (state.isDraftLoaded && !confirm("确认清除浏览器本地草稿，并重新载入最新线上快照？")) return;
      clearStorageDraft();
      loadData(true);
    };
  }

  const btnRefresh = document.getElementById("btnRefresh");
  if (btnRefresh) {
    btnRefresh.onclick = () => {
      if (state.isDraftLoaded && !confirm("当前有本地草稿，拉取最新线上快照会覆盖本地草稿。是否继续？")) return;
      clearStorageDraft();
      loadData(true);
    };
  }

  const btnLoadLatest = document.getElementById("btnLoadLatestSnapshot");
  if (btnLoadLatest) {
    btnLoadLatest.onclick = () => {
      clearStorageDraft();
      loadData(true);
    };
  }

  const btnDismiss = document.getElementById("btnDismissSnapshotBanner");
  if (btnDismiss) {
    btnDismiss.onclick = () => {
      const banner = document.getElementById("snapshotUpdateBanner");
      if (banner) banner.style.display = "none";
    };
  }
}

function initApp() {
  applyFiltersFromUrl();
  setupFilterEvents();
  setupEditModalEvents();
  setupFeedbackModalEvents();
  setupExportEvents();
  setupImportEvents();
  setupHeaderActions();
  loadData();
}

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", initApp);
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    state,
    parseIdNumber,
    isMarkedQuestion,
    hasNote,
    compareQuestions,
    getFilteredQuestions,
    computeTagStats,
    handleApprove,
    handleBatchApprove,
    renderDropdownFilters,
    renderQuestionList,
  };
}
