/**
 * PyDrill 题库审查台 (Admin 纯静态版)
 * 免服务端 · 5档质量分级(S/A/B/C/D) · 一键删题与撤销 · 折叠高级筛选 · 一键复制反馈
 */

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

const QUALITY_TIERS = {
  D: { label: "💀 D · 一眼烂题", short: "💀 D", rank: 0 },
  C: { label: "⚠️ C · 偏水凑数", short: "⚠️ C", rank: 1 },
  B: { label: "🔧 B · 瑕瑜互见", short: "🔧 B", rank: 2 },
  A: { label: "✅ A · 合格可用", short: "✅ A", rank: 3 },
  S: { label: "🌟 S · 精品好题", short: "🌟 S", rank: 4 },
};

const VALID_QUALITY_FILTERS = ["all", "CD", "D", "C", "B", "A", "S", "unrated"];
const VALID_SORTS = ["id_asc", "tier_asc", "tier_desc", "id_desc", "edited_desc", "added_desc", "added_asc"];

const state = {
  questions: [],
  tags: [],
  tagStats: null,
  prodIds: new Set(),
  qualityAudit: {}, // qid -> { tier, score, verdict, tags, reason, suggestion, dupOf, reviewer }
  qualityMeta: null,
  deletedIds: new Set(),

  remoteSnapshotMap: new Map(),
  remoteFingerprint: null,
  draftBaseFingerprint: null,
  isDraftLoaded: false,
  draftTime: null,

  reviewFeedbacks: {},
  feedbackTargetQid: null,

  filterStatus: "all", // all | needs_review | draft | verified | deleted
  filterScope: "all", // all | prod | v2_only | official | non_official
  filterQuality: "all", // all | CD | D | C | B | A | S | unrated
  selectedTags: new Set(),
  filterSource: "all",
  filterAddedAt: "all",
  filterTopic: "all",
  filterSubtopic: "all",
  filterType: "all",
  filterDifficulty: "all",
  filterIdStart: "",
  filterIdEnd: "",
  filterNote: "all",
  sortBy: "id_asc",
  searchKeyword: "",

  selectedQuestionIds: new Set(),
  editingQuestion: null,
  editSelectedTags: new Set(),
  pendingImportData: null,
};

const MARKED_NOTE_KEYWORDS = ["重复", "格式", "多选", "多答案"];

function titleCharLen(title) {
  return String(title || "").replace(/\s+/g, "").length;
}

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

function getAuditItem(qid) {
  return (state.qualityAudit && state.qualityAudit[qid]) || null;
}

function getQualityRank(qid) {
  const item = getAuditItem(qid);
  if (!item || !QUALITY_TIERS[item.tier]) return 5;
  return QUALITY_TIERS[item.tier].rank;
}

function getActiveQuestions() {
  return state.questions.filter((q) => !state.deletedIds.has(q.id));
}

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

function compareQuestions(a, b, sortBy) {
  const numA = parseIdNumber(a.id) ?? 0;
  const numB = parseIdNumber(b.id) ?? 0;

  if (sortBy === "id_desc") return numB - numA;
  if (sortBy === "id_asc") return numA - numB;

  if (sortBy === "tier_asc" || sortBy === "tier_desc") {
    const rA = getQualityRank(a.id);
    const rB = getQualityRank(b.id);
    if (rA !== rB) {
      if (rA === 5) return 1;
      if (rB === 5) return -1;
      return sortBy === "tier_asc" ? rA - rB : rB - rA;
    }
    const sA = Number(getAuditItem(a.id)?.score ?? (sortBy === "tier_asc" ? 999 : -1));
    const sB = Number(getAuditItem(b.id)?.score ?? (sortBy === "tier_asc" ? 999 : -1));
    if (sA !== sB) return sortBy === "tier_asc" ? sA - sB : sB - sA;
    return numA - numB;
  }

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

function showToast(message, type = "info", options = null) {
  if (typeof document === "undefined") return;
  const container = document.getElementById("toastContainer");
  if (!container) return;
  const toast = document.createElement("div");
  toast.className = `toast ${type}`;

  const msgSpan = document.createElement("span");
  msgSpan.textContent = message;
  toast.appendChild(msgSpan);

  let dismissed = false;
  const removeToast = () => {
    if (dismissed) return;
    dismissed = true;
    toast.style.opacity = "0";
    toast.style.transform = "translateY(10px)";
    setTimeout(() => toast.remove(), 220);
  };

  if (options && options.actionLabel && typeof options.onAction === "function") {
    const actionBtn = document.createElement("button");
    actionBtn.type = "button";
    actionBtn.className = "toast-undo-btn";
    actionBtn.textContent = options.actionLabel;
    actionBtn.onclick = () => {
      options.onAction();
      removeToast();
    };
    toast.appendChild(actionBtn);
  }

  container.appendChild(toast);
  const duration = (options && options.duration) || 3000;
  setTimeout(removeToast, duration);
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
  if (typeof document === "undefined") return;
  const indicator = document.getElementById("draftIndicator");
  if (!indicator) return;
  if (state.isDraftLoaded) {
    indicator.className = "draft-indicator active";
    indicator.innerHTML = `📝 草稿 (${formatTime(state.draftTime)})`;
    indicator.title = "当前正在使用保存在浏览器本地的修改草稿";
  } else {
    indicator.className = "draft-indicator clean";
    indicator.innerHTML = "📄 线上快照";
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
      deletedIds: Array.from(state.deletedIds),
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
  state.deletedIds = new Set();
  updateDraftIndicator();
  updateFeedbackBadge();
}

// 计算本轮审阅决策汇总（删除 / 审核通过 / 留意见 / 编辑）
function collectReviewDecisions() {
  const qMap = new Map(state.questions.map((q) => [q.id, q]));
  const deleted = [];
  for (const qid of state.deletedIds) {
    const q = qMap.get(qid);
    if (!q) continue;
    const audit = getAuditItem(qid);
    deleted.push({
      id: qid,
      title: q.title || "",
      inProd: state.prodIds.has(qid),
      tier: audit ? audit.tier : null,
    });
  }
  deleted.sort((a, b) => (parseIdNumber(a.id) ?? 0) - (parseIdNumber(b.id) ?? 0));

  const approved = [];
  const feedbacks = [];
  const edited = [];

  for (const q of state.questions) {
    if (state.deletedIds.has(q.id)) continue;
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
  return { deleted, approved, feedbacks, edited };
}

function updateFeedbackBadge() {
  if (typeof document === "undefined") return;
  const badge = document.getElementById("feedbackChangeBadge");
  if (!badge) return;
  const { deleted, approved, feedbacks, edited } = collectReviewDecisions();
  const total = new Set([
    ...deleted.map((x) => x.id),
    ...approved,
    ...feedbacks.map((x) => x.id),
    ...edited.map((x) => x.id),
  ]).size;
  badge.textContent = total > 0 ? `(${total})` : "";
}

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

function applyFiltersFromUrl() {
  if (typeof window === "undefined" || !window.location.search) return;
  const params = new URLSearchParams(window.location.search);
  const status = params.get("status");
  if (["all", "needs_review", "draft", "verified", "deleted"].includes(status)) {
    state.filterStatus = status;
  }
  const scope = params.get("scope");
  if (["all", "prod", "v2_only", "official", "non_official"].includes(scope)) {
    state.filterScope = scope;
  }
  const quality = params.get("quality");
  if (VALID_QUALITY_FILTERS.includes(quality)) {
    state.filterQuality = quality;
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
  if (VALID_SORTS.includes(sort)) {
    state.sortBy = sort;
    const sortFilter = document.getElementById("sortFilter");
    if (sortFilter) sortFilter.value = sort;
  }
  const scopeSel = document.getElementById("scopeFilter");
  if (scopeSel) scopeSel.value = state.filterScope;
  const qualitySel = document.getElementById("qualityFilter");
  if (qualitySel) qualitySel.value = state.filterQuality;
}

function buildCurrentFilterUrl() {
  const url = new URL(window.location.href);
  url.search = "";
  if (state.filterStatus !== "all") url.searchParams.set("status", state.filterStatus);
  if (state.filterScope !== "all") url.searchParams.set("scope", state.filterScope);
  if (state.filterQuality !== "all") url.searchParams.set("quality", state.filterQuality);
  if (state.filterTopic !== "all") url.searchParams.set("topic", state.filterTopic);
  if (state.filterSubtopic !== "all") url.searchParams.set("subtopic", state.filterSubtopic);
  if (state.searchKeyword.trim()) url.searchParams.set("q", state.searchKeyword.trim());
  if (state.sortBy !== "id_asc") url.searchParams.set("sort", state.sortBy);
  return url.toString();
}

function getFilteredQuestions() {
  const kw = state.searchKeyword.trim().toLowerCase();
  const startNum = parseIdNumber(state.filterIdStart);
  const endNum = parseIdNumber(state.filterIdEnd);

  const sourcePool =
    state.filterStatus === "deleted"
      ? state.questions.filter((q) => state.deletedIds.has(q.id))
      : getActiveQuestions();

  const filtered = sourcePool.filter((q) => {
    if (state.filterStatus !== "all" && state.filterStatus !== "deleted" && q.status !== state.filterStatus) {
      return false;
    }

    if (state.filterScope === "prod" && !state.prodIds.has(q.id)) return false;
    if (state.filterScope === "v2_only" && state.prodIds.has(q.id)) return false;
    if (state.filterScope === "official" && !OFFICIAL_TOPIC_SET.has(q.topic || "")) return false;
    if (state.filterScope === "non_official" && OFFICIAL_TOPIC_SET.has(q.topic || "")) return false;

    const audit = getAuditItem(q.id);
    if (state.filterQuality !== "all") {
      if (state.filterQuality === "CD") {
        if (!audit || (audit.tier !== "C" && audit.tier !== "D")) return false;
      } else if (state.filterQuality === "unrated") {
        if (audit && audit.tier) return false;
      } else {
        if (!audit || audit.tier !== state.filterQuality) return false;
      }
    }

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
      const auditHit = audit
        ? (audit.reason || "").toLowerCase().includes(kw) ||
          (audit.suggestion || "").toLowerCase().includes(kw) ||
          (audit.dupOf || "").toLowerCase().includes(kw) ||
          (audit.tags || []).some((t) => t.toLowerCase().includes(kw))
        : false;
      const hit =
        auditHit ||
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

async function loadData(forceClean = false) {
  const offlineBanner = document.getElementById("offlineBanner");
  const snapshotBanner = document.getElementById("snapshotUpdateBanner");
  if (snapshotBanner) snapshotBanner.style.display = "none";

  const cacheBust = `t=${Date.now()}`;
  let remoteQuestions = null;
  let remoteTags = null;

  try {
    const [resQ, resT, resP, resA] = await Promise.all([
      fetch(`./data/questions.json?${cacheBust}`),
      fetch(`./data/tags.json?${cacheBust}`),
      fetch(`./data/prod-ids.json?${cacheBust}`).catch(() => null),
      fetch(`./data/quality-audit.json?${cacheBust}`).catch(() => null),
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
    if (resA && resA.ok) {
      const auditDoc = await resA.json();
      if (auditDoc && auditDoc.items && typeof auditDoc.items === "object") {
        state.qualityAudit = auditDoc.items;
        state.qualityMeta = auditDoc;
      }
    }
  } catch (err) {
    console.warn("拉取 ./data/ 失败:", err);
  }

  if (!forceClean) {
    const draft = loadDraftFromStorage();
    if (draft) {
      state.questions = draft.list;
      state.tags = remoteTags || state.tags;
      state.isDraftLoaded = true;
      state.draftTime = draft.meta ? draft.meta.updatedAt : null;
      state.draftBaseFingerprint = draft.meta ? draft.meta.baseFingerprint : null;
      state.reviewFeedbacks = (draft.meta && draft.meta.reviewFeedbacks) || {};
      const validIds = new Set(state.questions.map((q) => q.id));
      state.deletedIds = new Set(
        ((draft.meta && draft.meta.deletedIds) || []).filter((id) => validIds.has(id))
      );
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

      state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
      if (offlineBanner) offlineBanner.style.display = "none";
      refreshAllViews();
      showToast(`已从本地草稿恢复 (${getActiveQuestions().length} 题)`, "info");
      return;
    }
  }

  if (remoteQuestions && remoteTags) {
    state.questions = remoteQuestions;
    state.tags = remoteTags;
    state.isDraftLoaded = false;
    state.draftTime = null;
    state.draftBaseFingerprint = state.remoteFingerprint;
    state.reviewFeedbacks = {};
    state.deletedIds = new Set();
    updateDraftIndicator();

    state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
    if (offlineBanner) offlineBanner.style.display = "none";
    refreshAllViews();
    showToast(`已载入最新线上快照 (共 ${state.questions.length} 题)`, "success");
  } else {
    if (offlineBanner) offlineBanner.style.display = "flex";
    showToast("无法自动加载题库快照，请从本地文件载入整库", "error");
  }
}

function refreshAllViews() {
  updateHeaderStats();
  renderQualityTierBar();
  renderTagStatsGrid();
  renderQuestionList();
  updateFeedbackBadge();
}

function updateHeaderStats() {
  if (typeof document === "undefined") return;
  const active = getActiveQuestions();
  const total = active.length;
  const verified = active.filter((q) => q.status === "verified").length;
  const needsReview = active.filter((q) => q.status === "needs_review").length;
  const draft = active.filter((q) => q.status === "draft").length;
  const deletedCount = state.deletedIds.size;

  const statAll = document.getElementById("statAll");
  const statVerified = document.getElementById("statVerified");
  const statNeedsReview = document.getElementById("statNeedsReview");
  const statDraft = document.getElementById("statDraft");
  const statDeleted = document.getElementById("statDeleted");

  if (statAll) statAll.textContent = `全部 ${total}`;
  if (statVerified) statVerified.textContent = `已通过 ${verified}`;
  if (statNeedsReview) statNeedsReview.textContent = `待重审 ${needsReview}`;
  if (statDraft) {
    statDraft.textContent = `草稿 ${draft}`;
    statDraft.style.display = draft > 0 || state.filterStatus === "draft" ? "inline-flex" : "none";
  }
  if (statDeleted) {
    statDeleted.textContent = `🗑️ 待删 ${deletedCount}`;
    statDeleted.classList.toggle("has-deleted", deletedCount > 0);
  }

  document.querySelectorAll(".stat-pill").forEach((pill) => {
    pill.classList.toggle("active", pill.dataset.status === state.filterStatus);
  });
}

function renderQualityTierBar() {
  if (typeof document === "undefined") return;
  const bar = document.getElementById("qualityTierBar");
  if (!bar) return;

  const hasAudit = state.qualityAudit && Object.keys(state.qualityAudit).length > 0;
  bar.style.display = hasAudit ? "flex" : "none";
  if (!hasAudit) return;

  const active = getActiveQuestions();
  const counts = { S: 0, A: 0, B: 0, C: 0, D: 0 };
  for (const q of active) {
    const a = getAuditItem(q.id);
    if (a && counts[a.tier] !== undefined) counts[a.tier]++;
  }

  const setTxt = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setTxt("tierPillCD", `🔴 建议淘汰 C+D (${counts.C + counts.D})`);
  setTxt("tierPillD", `💀 D 烂题 (${counts.D})`);
  setTxt("tierPillC", `⚠️ C 偏水 (${counts.C})`);
  setTxt("tierPillB", `🔧 B 可修 (${counts.B})`);
  setTxt("tierPillA", `✅ A 合格 (${counts.A})`);
  setTxt("tierPillS", `🌟 S 精品 (${counts.S})`);

  bar.querySelectorAll(".tier-pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tier === state.filterQuality);
  });

  const qualitySel = document.getElementById("qualityFilter");
  if (qualitySel) qualitySel.value = state.filterQuality;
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
    tip.textContent = `在库题数: ${statsDoc.questionCount} | 标签命中: ${statsDoc.totalTagHits} | 欠频: ${deficitCount} | 超额: ${overCount}`;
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
      renderTagStatsGrid();
      renderQuestionList();
    };
    grid.appendChild(item);
  });
}

function renderScopeFilter() {
  const sel = document.getElementById("scopeFilter");
  if (!sel) return;
  const active = getActiveQuestions();
  const prodCnt = active.filter((q) => state.prodIds.has(q.id)).length;
  const v2OnlyCnt = active.length - prodCnt;
  const offCnt = active.filter((q) => OFFICIAL_TOPIC_SET.has(q.topic || "")).length;
  const nonOffCnt = active.length - offCnt;
  sel.innerHTML = `
    <option value="all">全部范围 (${active.length})</option>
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
  const active = getActiveQuestions();
  const counts = {};
  for (const q of active) {
    const k = q.source || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterSource !== "all" && !counts[state.filterSource]) state.filterSource = "all";
  sel.innerHTML =
    `<option value="all">全部来源 (${active.length})</option>` +
    Object.keys(counts)
      .sort()
      .map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]})</option>`)
      .join("");
  sel.value = state.filterSource;
}

function renderAddedAtFilter() {
  const sel = document.getElementById("addedAtFilter");
  if (!sel) return;
  const active = getActiveQuestions();
  const counts = {};
  for (const q of active) {
    const k = q.addedAt || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterAddedAt !== "all" && !counts[state.filterAddedAt]) state.filterAddedAt = "all";
  const dates = Object.keys(counts)
    .filter((k) => k !== "未知")
    .sort((a, b) => b.localeCompare(a));
  if (counts["未知"]) dates.push("未知");
  sel.innerHTML =
    `<option value="all">全部日期 (${active.length})</option>` +
    dates.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]})</option>`).join("");
  sel.value = state.filterAddedAt;
}

function renderTopicFilter() {
  const sel = document.getElementById("topicFilter");
  if (!sel) return;
  const active = getActiveQuestions();
  const counts = {};
  for (const q of active) {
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
    `<option value="all">全部科目 (${active.length})</option>` +
    officialOpts.join("") +
    otherOpts.join("");
  sel.value = state.filterTopic;
}

function renderSubtopicFilter() {
  const sel = document.getElementById("subtopicFilter");
  if (!sel) return;
  const active = getActiveQuestions();
  const baseList =
    state.filterTopic === "all"
      ? active
      : active.filter((q) => (q.topic || "未知") === state.filterTopic);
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
  const active = getActiveQuestions();
  const counts = {};
  for (const q of active) {
    const k = q.type || "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterType !== "all" && !counts[state.filterType]) state.filterType = "all";
  const types = Object.keys(counts).sort((a, b) => a.localeCompare(b, "zh-CN"));
  sel.innerHTML =
    `<option value="all">全部题型 (${active.length})</option>` +
    types.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)} (${counts[k]})</option>`).join("");
  sel.value = state.filterType;
}

function renderDifficultyFilter() {
  const sel = document.getElementById("difficultyFilter");
  if (!sel) return;
  const active = getActiveQuestions();
  const counts = {};
  for (const q of active) {
    const k = q.difficulty !== undefined && q.difficulty !== null ? String(q.difficulty) : "未知";
    counts[k] = (counts[k] || 0) + 1;
  }
  if (state.filterDifficulty !== "all" && !counts[state.filterDifficulty]) state.filterDifficulty = "all";
  const diffs = Object.keys(counts).sort((a, b) => a.localeCompare(b));
  sel.innerHTML =
    `<option value="all">全部难度 (${active.length})</option>` +
    diffs.map((k) => `<option value="${escapeHtml(k)}">难度 ${escapeHtml(k)} (${counts[k]})</option>`).join("");
  sel.value = state.filterDifficulty;
}

function renderNoteFilter() {
  const sel = document.getElementById("noteFilter");
  if (!sel) return;
  const active = getActiveQuestions();
  const hasNoteCount = active.filter(hasNote).length;
  const markedCount = active.filter(isMarkedQuestion).length;
  const fbCount = active.filter((q) => (state.reviewFeedbacks[q.id] || "").trim()).length;
  sel.innerHTML = `
    <option value="all">全部备注 (${active.length})</option>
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

function updateAdvFilterBadgeAndReset() {
  if (typeof document === "undefined") return;
  const advCount =
    (state.filterQuality !== "all" ? 1 : 0) +
    (state.filterType !== "all" ? 1 : 0) +
    (state.filterDifficulty !== "all" ? 1 : 0) +
    (state.filterSource !== "all" ? 1 : 0) +
    (state.filterAddedAt !== "all" ? 1 : 0) +
    (state.filterNote !== "all" ? 1 : 0) +
    (state.filterIdStart.trim() || state.filterIdEnd.trim() ? 1 : 0) +
    (state.sortBy !== "id_asc" ? 1 : 0);

  const advBadge = document.getElementById("advFilterBadge");
  if (advBadge) advBadge.textContent = advCount > 0 ? `(${advCount})` : "";

  const anyActive =
    advCount > 0 ||
    state.filterStatus !== "all" ||
    state.filterScope !== "all" ||
    state.filterTopic !== "all" ||
    state.filterSubtopic !== "all" ||
    state.selectedTags.size > 0 ||
    state.searchKeyword.trim().length > 0;

  const btnReset = document.getElementById("btnResetAllFilters");
  if (btnReset) btnReset.style.display = anyActive ? "inline-flex" : "none";
}

function renderActiveFilterChips() {
  if (typeof document === "undefined") return;
  const box = document.getElementById("activeFilterChips");
  if (!box) return;
  box.innerHTML = "";

  const addChip = (label, onRemove) => {
    const chip = document.createElement("span");
    chip.className = "filter-chip";
    chip.innerHTML = `${escapeHtml(label)} <span class="filter-chip-remove" title="移除">✕</span>`;
    chip.querySelector(".filter-chip-remove").onclick = () => {
      onRemove();
      renderQualityTierBar();
      renderTagStatsGrid();
      renderQuestionList();
    };
    box.appendChild(chip);
  };

  if (state.filterQuality !== "all") {
    const qLabels = { CD: "质量: C+D", unrated: "质量: 未评级" };
    const lbl = qLabels[state.filterQuality] || `质量: ${state.filterQuality}`;
    addChip(lbl, () => { state.filterQuality = "all"; });
  }
  if (state.filterType !== "all") {
    addChip(`题型: ${state.filterType}`, () => { state.filterType = "all"; });
  }
  if (state.filterDifficulty !== "all") {
    addChip(`难度: ${state.filterDifficulty}`, () => { state.filterDifficulty = "all"; });
  }
  if (state.filterSource !== "all") {
    addChip(`来源: ${state.filterSource}`, () => { state.filterSource = "all"; });
  }
  if (state.filterAddedAt !== "all") {
    addChip(`入库: ${state.filterAddedAt}`, () => { state.filterAddedAt = "all"; });
  }
  if (state.filterNote !== "all") {
    const map = { has_note: "有改动备注", has_feedback: "有我的意见", marked: "标记题" };
    addChip(`备注: ${map[state.filterNote] || state.filterNote}`, () => { state.filterNote = "all"; });
  }
  if (state.filterIdStart.trim() || state.filterIdEnd.trim()) {
    addChip(`题号: ${state.filterIdStart || "*"}~${state.filterIdEnd || "*"}`, () => {
      state.filterIdStart = "";
      state.filterIdEnd = "";
      const s = document.getElementById("idRangeStart");
      const e = document.getElementById("idRangeEnd");
      if (s) s.value = "";
      if (e) e.value = "";
    });
  }
  if (state.sortBy !== "id_asc") {
    const sortNames = {
      tier_asc: "排序: 烂题优先",
      tier_desc: "排序: 精品优先",
      id_desc: "排序: 题号降序",
      edited_desc: "排序: 最近改动",
      added_desc: "排序: 入库新→旧",
      added_asc: "排序: 入库旧→新",
    };
    addChip(sortNames[state.sortBy] || state.sortBy, () => {
      state.sortBy = "id_asc";
      const sf = document.getElementById("sortFilter");
      if (sf) sf.value = "id_asc";
    });
  }
  state.selectedTags.forEach((tagName) => {
    addChip(`标签: ${tagName}`, () => {
      state.selectedTags.delete(tagName);
    });
  });

  updateAdvFilterBadgeAndReset();
}

function updateBatchBar() {
  if (typeof document === "undefined") return;
  const normalControls = document.getElementById("normalBatchControls");
  const deletedControls = document.getElementById("deletedBatchControls");
  const selBar = document.getElementById("batchSelectionBar");
  const selCountEl = document.getElementById("batchSelCount");

  const isDeletedTab = state.filterStatus === "deleted";
  if (normalControls) normalControls.style.display = isDeletedTab ? "none" : "inline-flex";
  if (deletedControls) {
    deletedControls.style.display = isDeletedTab && state.deletedIds.size > 0 ? "inline-flex" : "none";
  }

  const count = state.selectedQuestionIds.size;
  if (selBar) selBar.style.display = !isDeletedTab && count > 0 ? "inline-flex" : "none";
  if (selCountEl) selCountEl.textContent = `已选 ${count} 题`;
}

function renderQuestionList() {
  if (typeof document === "undefined") return;
  renderDropdownFilters();
  renderActiveFilterChips();
  const container = document.getElementById("questionList");
  if (!container) return;
  container.innerHTML = "";

  const filtered = getFilteredQuestions();
  const activeTotal = getActiveQuestions().length;

  const resultCountText = document.getElementById("resultCountText");
  const filteredExportCount = document.getElementById("filteredExportCount");
  const importFilterCount = document.getElementById("importFilterCount");

  if (resultCountText) {
    resultCountText.textContent =
      state.filterStatus === "deleted"
        ? `待删列表 ${filtered.length} 题（可随时恢复）`
        : `显示 ${filtered.length} / 在库 ${activeTotal} 题`;
  }
  if (filteredExportCount) filteredExportCount.textContent = String(filtered.length);
  if (importFilterCount) importFilterCount.textContent = String(filtered.length);

  updateBatchBar();
  updateFeedbackBadge();

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="card-panel" style="text-align: center; color: var(--muted); padding: 36px 20px;">
        ${state.filterStatus === "deleted" ? "🗑️ 待删列表为空" : "🔍 没有匹配到符合条件的题目"}
      </div>
    `;
    return;
  }

  filtered.forEach((q) => {
    const isDeleted = state.deletedIds.has(q.id);
    const isSelected = state.selectedQuestionIds.has(q.id);
    const inProd = state.prodIds.has(q.id);
    const myFeedback = (state.reviewFeedbacks[q.id] || "").trim();
    const audit = getAuditItem(q.id);

    const card = document.createElement("div");
    card.className = `q-card status-${q.status} ${isDeleted ? "is-deleted" : ""} ${isSelected ? "selected" : ""}`;
    card.id = `qcard-${q.id}`;

    let statusBadgeText = "已通过";
    if (q.status === "needs_review") statusBadgeText = "待重审";
    if (q.status === "draft") statusBadgeText = "草稿";

    const scopeBadgeHtml = inProd
      ? `<span class="badge badge-prod" title="当前已上线正式站">🌐 正式站</span>`
      : `<span class="badge badge-v2-only" title="仅在 v2 审查库，尚未合入正式站">🧪 仅v2</span>`;

    const topicSubLabel = q.subtopic ? `${q.topic || "未知"} · ${q.subtopic}` : (q.topic || "未知");
    const topicBadgeHtml = `<span class="badge badge-topic-sub">${escapeHtml(topicSubLabel)}</span>`;

    const tierBadgeHtml =
      audit && QUALITY_TIERS[audit.tier]
        ? `<span class="badge badge-tier-${escapeHtml(audit.tier)}" title="AI质检评分 ${escapeHtml(audit.score)}">${escapeHtml(QUALITY_TIERS[audit.tier].short)} · ${escapeHtml(audit.score)}分</span>`
        : "";

    const statusBadgeHtml = isDeleted
      ? `<span class="badge badge-status-deleted">🗑️ 待删</span>`
      : `<span class="badge badge-status-${escapeHtml(q.status)}">${statusBadgeText}</span>`;

    const metaParts = [];
    if (q.type) metaParts.push(escapeHtml(q.type));
    if (q.difficulty) metaParts.push(`难度${escapeHtml(q.difficulty)}`);
    metaParts.push(`r${q.revision || 0}`);
    metaParts.push(escapeHtml(q.source || "未知来源"));
    if (q.addedAt && q.addedAt !== "未知") metaParts.push(escapeHtml(q.addedAt));
    const tagsInline = (q.tags || []).map((t) => `#${escapeHtml(t)}`).join(" ");

    let qualityBarHtml = "";
    if (audit && QUALITY_TIERS[audit.tier]) {
      const issueTagsHtml = (audit.tags || [])
        .map((t) => `<span class="quality-tag-pill">${escapeHtml(t)}</span>`)
        .join("");
      const dupHtml = audit.dupOf
        ? `<button type="button" class="quality-dup-link" data-jump-qid="${escapeHtml(audit.dupOf)}" title="点击搜索对比 ${escapeHtml(audit.dupOf)}">🔁 疑似重复: ${escapeHtml(audit.dupOf)}</button>`
        : "";
      const suggestionHtml = audit.suggestion
        ? `<div class="quality-suggestion">💡 <b>建议:</b> ${escapeHtml(audit.suggestion)}</div>`
        : "";
      qualityBarHtml = `
        <div class="quality-audit-bar tier-${escapeHtml(audit.tier)}">
          <div class="quality-audit-main">
            <b>${escapeHtml(QUALITY_TIERS[audit.tier].label)} (${escapeHtml(audit.score)}分)</b>
            ${issueTagsHtml}
            ${dupHtml}
            <span>${escapeHtml(audit.reason)}</span>
          </div>
          ${suggestionHtml}
        </div>
      `;
    }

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

    const footerLeftHtml = isDeleted
      ? `<button class="btn btn-sm btn-success btn-restore-card" data-qid="${escapeHtml(q.id)}">↩️ 恢复题目</button>`
      : `<button class="btn btn-sm btn-danger-outline btn-delete-card" data-qid="${escapeHtml(q.id)}" title="一眼烂题？直接移入待删列表（可撤销）">🗑️ 删掉</button>`;

    const footerRightHtml = isDeleted
      ? `<button class="btn btn-sm btn-copy-card-code" data-qid="${escapeHtml(q.id)}">📋 复制代码</button>`
      : `
        <button class="btn btn-sm btn-copy-card-code" data-qid="${escapeHtml(q.id)}" title="复制本题 Python 代码">📋 复制代码</button>
        <button class="btn btn-sm btn-feedback-card ${myFeedback ? "btn-feedback-has" : ""}" data-qid="${escapeHtml(q.id)}" title="记录修改意见，稍后一键复制发给 AI">
          💬 ${myFeedback ? "修改意见" : "留意见"}
        </button>
        <button class="btn btn-sm btn-primary btn-edit-card" data-qid="${escapeHtml(q.id)}">✏️ 编辑</button>
        ${
          q.status !== "verified"
            ? `<button class="btn btn-sm btn-success btn-approve-card" data-qid="${escapeHtml(q.id)}">✓ 通过</button>`
            : ""
        }
      `;

    card.innerHTML = `
      <div class="q-header">
        <div class="q-meta-left">
          ${
            isDeleted
              ? ""
              : `<label class="q-checkbox-label" title="选择本题进行批量操作">
                   <input type="checkbox" class="q-card-checkbox" data-qid="${escapeHtml(q.id)}" ${isSelected ? "checked" : ""}>
                 </label>`
          }
          <span class="q-id">${escapeHtml(q.id)}</span>
          ${scopeBadgeHtml}
          ${topicBadgeHtml}
          ${tierBadgeHtml}
          ${statusBadgeHtml}
        </div>
        <div class="q-meta-right">
          <span>${metaParts.join(" · ")}</span>
          ${tagsInline ? `<span class="q-tags-inline">${tagsInline}</span>` : ""}
        </div>
      </div>

      ${qualityBarHtml}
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
          <span style="color:var(--muted);font-size:12px;">Python 3.12 沙箱已核验</span>
        </div>
      </div>

      <div class="q-footer">
        <div class="q-footer-left">${footerLeftHtml}</div>
        <div class="q-footer-right">${footerRightHtml}</div>
      </div>
    `;

    container.appendChild(card);
  });
}

function handleDelete(qid) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q || state.deletedIds.has(qid)) return;

  state.deletedIds.add(qid);
  state.selectedQuestionIds.delete(qid);
  saveDraftToStorage();
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
  refreshAllViews();

  showToast(`已将 ${qid} 移入待删列表`, "info", {
    actionLabel: "↩️ 撤销",
    duration: 5000,
    onAction: () => handleRestore(qid),
  });
}

function handleRestore(qid) {
  if (!state.deletedIds.has(qid)) return;
  state.deletedIds.delete(qid);
  if (state.filterStatus === "deleted" && state.deletedIds.size === 0) {
    state.filterStatus = "all";
  }
  saveDraftToStorage();
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
  refreshAllViews();
  showToast(`已恢复题目 ${qid}`, "success");
}

function handleBatchDelete() {
  const targets = Array.from(state.selectedQuestionIds).filter((id) =>
    state.questions.some((q) => q.id === id && !state.deletedIds.has(id))
  );
  if (targets.length === 0) {
    showToast("请先选择题目", "info");
    return;
  }

  const ok =
    typeof confirm !== "undefined"
      ? confirm(`确认将选中的 ${targets.length} 道题移入待删列表吗？（可随时在「待删」页恢复）`)
      : true;
  if (!ok) return;

  targets.forEach((id) => state.deletedIds.add(id));
  state.selectedQuestionIds.clear();
  saveDraftToStorage();
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
  refreshAllViews();

  showToast(`已将 ${targets.length} 道题移入待删列表`, "info", {
    actionLabel: "↩️ 撤销",
    duration: 5000,
    onAction: () => {
      targets.forEach((id) => state.deletedIds.delete(id));
      saveDraftToStorage();
      state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
      refreshAllViews();
      showToast(`已撤销删除 ${targets.length} 道题`, "success");
    },
  });
}

function handleRestoreAllDeleted() {
  const count = state.deletedIds.size;
  if (count === 0) return;
  const ok =
    typeof confirm !== "undefined"
      ? confirm(`确认恢复待删列表中的全部 ${count} 道题目吗？`)
      : true;
  if (!ok) return;

  state.deletedIds.clear();
  state.filterStatus = "all";
  saveDraftToStorage();
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
  refreshAllViews();
  showToast(`已恢复全部 ${count} 道题目`, "success");
}

function handleBatchApprove() {
  if (state.selectedQuestionIds.size === 0) {
    showToast("请先选择题目", "info");
    return;
  }
  const selectedTargets = getActiveQuestions().filter((q) => state.selectedQuestionIds.has(q.id));
  if (selectedTargets.length === 0) return;

  const count = selectedTargets.length;
  const ok =
    typeof confirm !== "undefined"
      ? confirm(`确认将选中的 ${count} 道题目审核通过吗？`)
      : true;
  if (!ok) return;

  selectedTargets.forEach((q) => {
    q.status = "verified";
    delete state.reviewFeedbacks[q.id];
  });

  state.selectedQuestionIds.clear();
  saveDraftToStorage();
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
  refreshAllViews();
  showToast(`已批量审核通过 ${count} 道题目！`, "success");
}

function handleApprove(qid) {
  const q = state.questions.find((x) => x.id === qid);
  if (!q) return;

  q.status = "verified";
  delete state.reviewFeedbacks[qid];

  saveDraftToStorage();
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
  refreshAllViews();
  showToast(`题目 ${qid} 已审核通过 (verified)`, "success");
}

function resetAllFilters() {
  state.filterStatus = "all";
  state.filterScope = "all";
  state.filterQuality = "all";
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

  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v;
  };
  setVal("searchInput", "");
  setVal("idRangeStart", "");
  setVal("idRangeEnd", "");
  setVal("sortFilter", "id_asc");
  setVal("qualityFilter", "all");

  refreshAllViews();
  showToast("已重置所有筛选条件", "info");
}

function setupFilterEvents() {
  const headerStats = document.getElementById("headerStats");
  if (headerStats) {
    headerStats.onclick = (e) => {
      const pill = e.target.closest(".stat-pill");
      if (!pill) return;
      state.filterStatus = pill.dataset.status;
      state.selectedQuestionIds.clear();
      updateHeaderStats();
      renderQuestionList();
    };
  }

  const qualityTierBar = document.getElementById("qualityTierBar");
  if (qualityTierBar) {
    qualityTierBar.onclick = (e) => {
      const pill = e.target.closest(".tier-pill");
      if (!pill) return;
      state.filterQuality = pill.dataset.tier;
      renderQualityTierBar();
      renderQuestionList();
    };
  }

  const searchInput = document.getElementById("searchInput");
  if (searchInput) {
    searchInput.oninput = (e) => {
      state.searchKeyword = e.target.value;
      renderQuestionList();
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

  bindSelect("scopeFilter", "filterScope");
  bindSelect("qualityFilter", "filterQuality", () => renderQualityTierBar());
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

  // 高级筛选抽屉折叠
  const btnAdv = document.getElementById("btnToggleAdvFilters");
  const advDrawer = document.getElementById("advFilterDrawer");
  if (btnAdv && advDrawer) {
    btnAdv.onclick = () => {
      const open = advDrawer.style.display === "none";
      advDrawer.style.display = open ? "block" : "none";
      btnAdv.classList.toggle("btn-active-toggle", open);
      btnAdv.setAttribute("aria-expanded", String(open));
    };
  }

  const btnReset = document.getElementById("btnResetAllFilters");
  if (btnReset) btnReset.onclick = resetAllFilters;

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
    };
  }

  const btnBatchApprove = document.getElementById("btnBatchApprove");
  if (btnBatchApprove) btnBatchApprove.onclick = handleBatchApprove;

  const btnBatchDelete = document.getElementById("btnBatchDelete");
  if (btnBatchDelete) btnBatchDelete.onclick = handleBatchDelete;

  const btnRestoreAll = document.getElementById("btnRestoreAllDeleted");
  if (btnRestoreAll) btnRestoreAll.onclick = handleRestoreAllDeleted;

  const btnCopyFeedback = document.getElementById("btnCopyReviewFeedback");
  if (btnCopyFeedback) {
    btnCopyFeedback.onclick = () => {
      const { deleted, approved, feedbacks, edited } = collectReviewDecisions();
      if (deleted.length === 0 && approved.length === 0 && feedbacks.length === 0 && edited.length === 0) {
        showToast("你还没有删除、审核通过、留意见或编辑任何题目哦", "info");
        return;
      }
      const lines = ["【PyDrill 审查台审核反馈】"];
      if (deleted.length > 0) {
        const fmt = deleted.map((d) => (d.inProd ? `${d.id}(正式站)` : d.id));
        lines.push(`🗑️ 确认删除 (${deleted.length}题)：${fmt.join(", ")}`);
      }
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
      copyTextToClipboard(lines.join("\n"), "审核反馈已复制！直接粘贴到聊天框发给 AI 即可");
    };
  }

  const btnCopyLink = document.getElementById("btnCopyFilterLink");
  if (btnCopyLink) {
    btnCopyLink.onclick = () => {
      copyTextToClipboard(buildCurrentFilterUrl(), "当前筛选直达链接已复制！");
    };
  }

  const btnClearTag = document.getElementById("btnClearTagFilter");
  if (btnClearTag) {
    btnClearTag.onclick = () => {
      state.selectedTags.clear();
      renderTagStatsGrid();
      renderQuestionList();
    };
  }

  const tagPanel = document.getElementById("tagPanel");
  const btnToggleTagPanel = document.getElementById("btnToggleTagPanel");
  const btnCloseTagPanel = document.getElementById("btnCloseTagPanel");
  if (btnToggleTagPanel && tagPanel) {
    btnToggleTagPanel.onclick = () => {
      const show = tagPanel.style.display === "none";
      tagPanel.style.display = show ? "block" : "none";
      closeMoreMenu();
    };
  }
  if (btnCloseTagPanel && tagPanel) {
    btnCloseTagPanel.onclick = () => {
      tagPanel.style.display = "none";
    };
  }
}

function closeMoreMenu() {
  const pop = document.getElementById("moreMenuPopover");
  const btn = document.getElementById("btnMoreMenu");
  if (pop) pop.style.display = "none";
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function setupMoreMenuEvents() {
  const btn = document.getElementById("btnMoreMenu");
  const pop = document.getElementById("moreMenuPopover");
  if (!btn || !pop) return;

  btn.onclick = (e) => {
    e.stopPropagation();
    const open = pop.style.display === "none";
    pop.style.display = open ? "flex" : "none";
    btn.setAttribute("aria-expanded", String(open));
  };

  pop.onclick = (e) => {
    if (e.target.closest(".menu-item")) {
      setTimeout(closeMoreMenu, 0);
    }
  };

  document.addEventListener("click", (e) => {
    if (!e.target.closest(".more-menu-wrap")) {
      closeMoreMenu();
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMoreMenu();
  });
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
  state.tagStats = computeTagStats(getActiveQuestions(), state.tags);

  const editModal = document.getElementById("editModal");
  if (editModal) editModal.style.display = "none";

  refreshAllViews();
  showToast(`题目 ${qid} 已保存（版本 r${updatedQuestion.revision}，状态 needs_review）`, "success");
}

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
        refreshAllViews();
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
      refreshAllViews();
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
        updateBatchBar();
      }
    });

    questionList.onclick = (e) => {
      const jumpBtn = e.target.closest(".quality-dup-link");
      if (jumpBtn) {
        const targetId = jumpBtn.dataset.jumpQid;
        if (targetId) {
          state.filterStatus = "all";
          state.filterQuality = "all";
          state.filterScope = "all";
          state.filterTopic = "all";
          state.filterSubtopic = "all";
          state.searchKeyword = targetId;
          const si = document.getElementById("searchInput");
          if (si) si.value = targetId;
          refreshAllViews();
        }
        return;
      }

      const deleteBtn = e.target.closest(".btn-delete-card");
      if (deleteBtn) {
        handleDelete(deleteBtn.dataset.qid);
        return;
      }

      const restoreBtn = e.target.closest(".btn-restore-card");
      if (restoreBtn) {
        handleRestore(restoreBtn.dataset.qid);
        return;
      }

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

  const btnExportFull = document.getElementById("btnExportFull");
  if (btnExportFull) {
    btnExportFull.onclick = () => {
      const active = getActiveQuestions();
      if (active.length === 0) {
        showToast("在库题目为空，无数据可导出", "error");
        return;
      }
      const filename = `pydrill-questions-full-${getExportDateString()}.json`;
      downloadJson(active, filename);
      const delCount = state.deletedIds.size;
      const msg = delCount > 0
        ? `已导出整库 (${active.length} 题，已剔除 ${delCount} 道待删题)`
        : `已导出整库 (${active.length} 题)`;
      showToast(msg, "success");
    };
  }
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
      state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
      refreshAllViews();

      if (reportBox) {
        reportBox.style.display = "block";
        reportBox.innerHTML = `
          <div style="font-size: 13.5px; font-weight: 600; margin-bottom: 6px;">🎉 导入完成</div>
          <div style="font-size: 13px; color: var(--ink-secondary); line-height: 1.6;">
            • 覆盖更新: <b>${updatedCount}</b> 题 · 新增追加: <b>${addedCount}</b> 题 · 跳过: <b>${skippedCount}</b> 题 · 整库: <b>${getActiveQuestions().length}</b> 题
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
          state.deletedIds = new Set();
          saveDraftToStorage();
          try {
            const resTags = await fetch(`./data/tags.json?t=${Date.now()}`);
            if (resTags.ok) state.tags = await resTags.json();
          } catch {}
          state.tagStats = computeTagStats(getActiveQuestions(), state.tags);
          const offlineBanner = document.getElementById("offlineBanner");
          if (offlineBanner) offlineBanner.style.display = "none";
          refreshAllViews();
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
      if (state.isDraftLoaded && !confirm("确认清除浏览器本地草稿（含待删记录与意见），并重新载入最新线上快照？")) return;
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
  setupMoreMenuEvents();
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
    getActiveQuestions,
    getFilteredQuestions,
    computeTagStats,
    collectReviewDecisions,
    handleApprove,
    handleBatchApprove,
    handleDelete,
    handleRestore,
    handleBatchDelete,
    renderDropdownFilters,
    renderQuestionList,
  };
}
